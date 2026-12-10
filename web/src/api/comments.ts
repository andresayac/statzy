/** Comments on a dashboard's blocks. */

/** A comment on a block of a dashboard. */
export interface DashboardComment {
  id: string;
  author: string | null;
  mine: boolean;
  /** Null once deleted: it keeps its place in the thread. */
  body: string | null;
  mentions: { id: string; name: string }[];
  created_at: string;
  edited_at: string | null;
}

/** A thread of comments on one block. */
export interface CommentThread {
  id: string;
  block: string;
  resolved: boolean;
  resolved_by: string | null;
  resolved_at: string | null;
  /** This person may mark it resolved or open it again. */
  can_resolve: boolean;
  comments: DashboardComment[];
}

/** Someone who sees the dashboard: a comment may mention them. */
export interface CommentPerson {
  id: string;
  name: string;
  me: boolean;
}

/** What a comment says, and the people it mentions (written in it as @Name). */
export interface CommentInput {
  body: string;
  mentions: string[];
}
