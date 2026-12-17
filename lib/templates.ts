export const TEMPLATES: Record<string, { name: string; recurrence: string; tasks: string[] }> = {
  gst: { name: 'GST monthly return', recurrence: 'Monthly', tasks: ['Collect sales and purchase registers', 'Reconcile GSTR-2B with purchase books', 'Prepare GSTR-1', 'File GSTR-1', 'Prepare GSTR-3B and tax challan', 'File GSTR-3B'] },
  bk: { name: 'Monthly bookkeeping', recurrence: 'Monthly', tasks: ['Import bank statements', 'Categorise transactions', 'Reconcile bank and cash', 'Review payables and receivables', 'Send MIS report to client'] },
  tds: { name: 'TDS quarterly return', recurrence: 'Quarterly', tasks: ['Collect TDS challans', 'Verify deductee PANs', 'Prepare 24Q / 26Q', 'File return on TRACES', 'Issue Form 16A'] },
  itr: { name: 'Income tax return', recurrence: 'Yearly', tasks: ['Request Form 16, AIS and 26AS', 'Collect investment proofs', 'Compute income and tax', 'Partner review', 'File ITR and e-verify'] },
  aud: { name: 'Statutory audit', recurrence: 'Yearly', tasks: ['Engagement letter signed', 'Trial balance received', 'Vouching and verification', 'Draft financial statements', 'Audit report and UDIN'] },
  custom: { name: 'Custom (no checklist)', recurrence: 'None', tasks: [] }
};

export const STATUSES: [string, string][] = [
  ['planned', 'Planned'], ['progress', 'In progress'], ['waiting', 'Waiting on client'], ['review', 'Ready for review'], ['done', 'Completed']
];

export const LABELS = ['High priority', 'Needs reply', 'FYI', 'Waiting on client', 'Notice', 'Billing'];

export const FOLDERS: Record<string, string> = {
  inbox: 'Triage', later: 'Later', low: 'Low priority', scheduled: 'Scheduled', sent: 'Sent', cleared: 'Cleared', drafts: 'Drafts'
};
