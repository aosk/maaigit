// ---------- Asana: the user's tasks and projects ----------

/** An Asana task assigned to the user. */
export interface AsanaTask {
  gid: string;
  name: string;
  /** YYYY-MM-DD, if it has a due date. */
  dueOn?: string;
  notes?: string;
  url: string;
  project?: string;
  /** When it was created in Asana. */
  createdAt?: string;
}

export interface AsanaProject {
  gid: string;
  name: string;
}

/**
 * One way to change a task's status: the column it sits in on a project's board
 * (type "section"), or a dropdown field such as "Status" (type "field").
 */
export interface AsanaControl {
  type: 'section' | 'field';
  /** What it changes: the project name, or the field name. */
  label: string;
  /** For a field, its id (a section needs none). */
  fieldGid?: string;
  /** The option the task has now. */
  current?: string;
  options: { gid: string; name: string }[];
}

export interface AsanaStatus {
  configured: boolean;
  open: number;
  overdue: number;
  dueToday: number;
  error?: string;
}

/** GET /api/asana: the tasks that matter now, for Today. */
export interface AsanaOverview extends AsanaStatus {
  tasks: AsanaTask[];
}
