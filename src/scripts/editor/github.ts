/**
 * Minimal GitHub REST client for the /edit panel. Runs in the browser with a
 * fine-grained personal access token (Contents: read & write on this repo).
 *
 * "Commit" saves edits on the `editor-drafts` branch, which is not deployed.
 * "Push" fast-forwards `main` to that branch; Cloudflare deploys `main`.
 */

export const REPO = { owner: 'subankar406', name: 'Ruya-Law', branch: 'main', drafts: 'editor-drafts' } as const;

const API = `https://api.github.com/repos/${REPO.owner}/${REPO.name}`;

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface RemoteFile {
  path: string;
  sha: string;
  text: string;
}

export interface FileChange {
  path: string;
  /** UTF-8 text content (JSON files). */
  text?: string;
  /** Base64 content (uploaded images). */
  base64?: string;
}

export interface CommitResult {
  sha: string;
  url: string;
}

export type DeployState = 'pending' | 'success' | 'failure' | 'unknown';

function decodeBase64Utf8(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export class GitHub {
  constructor(private readonly token: string) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetch(path.startsWith('https://') ? path : API + path, {
      ...init,
      cache: 'no-store',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${this.token}`,
        'X-GitHub-Api-Version': '2022-11-28',
        ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      },
    });
    if (!res.ok) {
      let message = res.statusText;
      try {
        message = (await res.json()).message ?? message;
      } catch {
        /* keep statusText */
      }
      throw new GitHubError(message, res.status);
    }
    // 204 (e.g. "nothing to merge") and other empty responses have no JSON body.
    const body = await res.text();
    return (body ? JSON.parse(body) : undefined) as T;
  }

  /** Confirms the token can see the repository. */
  async checkAccess(): Promise<void> {
    await this.request('');
  }

  async readFile(path: string, ref: string = REPO.branch): Promise<RemoteFile> {
    const data = await this.request<{ sha: string; content: string }>(
      `/contents/${path}?ref=${encodeURIComponent(ref)}`,
    );
    return { path, sha: data.sha, text: decodeBase64Utf8(data.content) };
  }

  async headSha(branch: string = REPO.branch): Promise<string> {
    const ref = await this.request<{ object: { sha: string } }>(`/git/ref/heads/${branch}`);
    return ref.object.sha;
  }

  private setBranch(branch: string, sha: string, force: boolean) {
    return this.request(`/git/refs/heads/${branch}`, { method: 'PATCH', body: JSON.stringify({ sha, force }) });
  }

  /** Files that differ between the live site (main) and the drafts branch. */
  async unpublishedFiles(): Promise<string[]> {
    const data = await this.request<{ files?: Array<{ filename: string }> }>(
      `/compare/${REPO.branch}...${REPO.drafts}`,
    );
    return (data.files ?? []).map((f) => f.filename);
  }

  /**
   * Makes sure the drafts branch exists and includes everything on main, so
   * the editor never works on stale content and a later push is a fast-forward.
   */
  async syncDrafts(): Promise<void> {
    const main = await this.headSha();
    try {
      await this.headSha(REPO.drafts);
    } catch (err) {
      if (!(err instanceof GitHubError && err.status === 404)) throw err;
      await this.request('/git/refs', { method: 'POST', body: JSON.stringify({ ref: `refs/heads/${REPO.drafts}`, sha: main }) });
      return;
    }
    if ((await this.unpublishedFiles()).length === 0) {
      // Nothing waiting to go live: simply restart the drafts from the live site.
      await this.setBranch(REPO.drafts, main, true);
      return;
    }
    try {
      await this.request('/merges', {
        method: 'POST',
        body: JSON.stringify({ base: REPO.drafts, head: REPO.branch, commit_message: 'Bring editor drafts up to date with main' }),
      });
    } catch (err) {
      if (err instanceof GitHubError && err.status === 409)
        throw new GitHubError('The saved drafts clash with newer changes on the live site. Ask your developer to merge the “editor-drafts” branch.', 409);
      throw err;
    }
  }

  /** Makes the drafts branch live: fast-forwards main to it. Returns the deployed commit. */
  async publish(): Promise<string> {
    await this.syncDrafts();
    const sha = await this.headSha(REPO.drafts);
    await this.setBranch(REPO.branch, sha, false);
    return sha;
  }

  /**
   * Commits `changes` on top of the branch head in a single commit.
   * `expected` maps each edited JSON path to the blob sha it had when the
   * editor loaded it; if someone changed that file since, nothing is written.
   */
  async commit(changes: FileChange[], message: string, expected: Record<string, string>, branch: string = REPO.drafts): Promise<CommitResult> {
    const head = await this.headSha(branch);

    const current = await Promise.all(Object.keys(expected).map((path) => this.readFile(path, head)));
    const stale = current.filter((file) => file.sha !== expected[file.path]);
    if (stale.length) {
      throw new GitHubError(
        'Someone else saved changes to this content since you opened the editor. Reload the editor to get the latest version, then make your edits again.',
        409,
      );
    }

    const headCommit = await this.request<{ tree: { sha: string } }>(`/git/commits/${head}`);

    const tree = await Promise.all(
      changes.map(async (change) => {
        if (change.base64 !== undefined) {
          const blob = await this.request<{ sha: string }>('/git/blobs', {
            method: 'POST',
            body: JSON.stringify({ content: change.base64, encoding: 'base64' }),
          });
          return { path: change.path, mode: '100644', type: 'blob', sha: blob.sha };
        }
        return { path: change.path, mode: '100644', type: 'blob', content: change.text ?? '' };
      }),
    );

    const newTree = await this.request<{ sha: string }>('/git/trees', {
      method: 'POST',
      body: JSON.stringify({ base_tree: headCommit.tree.sha, tree }),
    });

    const commit = await this.request<{ sha: string; html_url: string }>('/git/commits', {
      method: 'POST',
      body: JSON.stringify({ message, tree: newTree.sha, parents: [head] }),
    });

    await this.setBranch(branch, commit.sha, false);

    return { sha: commit.sha, url: commit.html_url };
  }

  /**
   * State of the Cloudflare build ("Workers Builds" check run) for a commit.
   * Only runs started after `since` count: the drafts branch gets its own
   * (non-live) preview build for the same commit before it is pushed.
   */
  async deployState(sha: string, since: number): Promise<DeployState> {
    const data = await this.request<{ check_runs: Array<{ name: string; status: string; conclusion: string | null; started_at: string | null }> }>(
      `/commits/${sha}/check-runs`,
    );
    const runs = data.check_runs.filter((r) => !r.started_at || Date.parse(r.started_at) >= since - 5000);
    const run = runs.find((r) => /workers builds|cloudflare/i.test(r.name)) ?? runs[0];
    if (!run) return 'unknown';
    if (run.status !== 'completed') return 'pending';
    return run.conclusion === 'success' ? 'success' : 'failure';
  }
}
