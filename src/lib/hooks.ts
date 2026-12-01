import { useParams } from 'react-router';
import { useStore } from './store';
import { getTool } from './tools';

export function useProjectRoute() {
  const params = useParams();
  const store = useStore();
  const project = store.data.projects.find((p) => p.id === params.projectId);
  const tool = getTool(params.tool);
  const record = tool && params.recordId ? (store.data.records[tool.key] ?? []).find((r) => r.id === params.recordId && r.projectId === project?.id) : undefined;
  return { ...store, project, tool, record, params };
}
