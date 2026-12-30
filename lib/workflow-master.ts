export type MasterSnapshot = {version: 1; complete: true; projects: Array<{id: string; name: string; clientName: string; tasks: Array<{id: string; title: string; frequency: string; hours: string}>}>};
const isId = (v: unknown) => typeof v === 'string' && /^[0-9a-f]{24}$/.test(v);
export function validateMasterSnapshot(value: any): MasterSnapshot {
  if (value?.version !== 1 || value.complete !== true || !Array.isArray(value.projects)) throw new Error('Invalid Workflow response');
  const projectIds = new Set(), taskIds = new Set();
  for (const project of value.projects) {
    if (!isId(project?.id) || projectIds.has(project.id) || typeof project.name !== 'string' || !project.name.trim() ||
      typeof project.clientName !== 'string' || !Array.isArray(project.tasks) || !project.tasks.length) throw new Error('Invalid Workflow project');
    projectIds.add(project.id);
    for (const task of project.tasks) {
      if (!isId(task?.id) || taskIds.has(task.id) || typeof task.title !== 'string' || !task.title.trim() ||
          typeof task.frequency !== 'string' || typeof task.hours !== 'string') throw new Error('Invalid Workflow task');
      taskIds.add(task.id);
    }
  }
  return value;
}
export async function fetchMasterSnapshot(token: string, fetcher = fetch): Promise<MasterSnapshot> {
  const res = await fetcher('https://workflow.gatpsolutions.com/api/integrations/kaarbon/v1/master-tasks', {
    headers: {Authorization: 'Bearer ' + token}, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000)
  });
  if (!res.ok) throw new Error('Workflow API returned '+res.status);
  return validateMasterSnapshot(await res.json());
}
export function visibleMasterWork(row: any) {
  return !row.workflow_archived && !row.clients?.work_project_hidden &&
    (!row.clients?.workflow_project_id || Boolean(row.workflow_master_id));
}
