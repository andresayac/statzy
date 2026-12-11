/** The HTTP API's contract for the bell (GET /api/notifications): its kinds, and one notification as the app gets it. */

export const NOTIFICATION_KINDS = ['comment.mention', 'comment.reply', 'dashboard.shared', 'component.review', 'schedule.paused', 'schedule.failing', 'dataset.late', 'file.refresh_failed', 'dataset.schema_changed', 'guide.suggestion', 'metric.proposed'] as const;
export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

/** What a notification says, by name, and the app's path it leads to. */
export interface NotificationSubject {
  /** Where it leads in the app: a path such as /d/sales?comments=… */
  href: string;
  /** Names its words fill in: who, which dashboard, which dataset… */
  [name: string]: string;
}

export interface NotificationItem {
  id: string;
  kind: NotificationKind;
  subject: NotificationSubject;
  created_at: string;
  read: boolean;
  /** The team it happened in (organization/team). */
  team: string;
}
