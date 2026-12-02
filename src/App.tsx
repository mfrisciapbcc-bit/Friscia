import { HashRouter, MemoryRouter, Route, Routes, useParams } from 'react-router';
import { StoreProvider } from './lib/store';
import { Layout } from './components/Layout';
import { Portfolio } from './pages/Portfolio';
import { ProjectHome } from './pages/ProjectHome';
import { ToolListPage } from './pages/ToolListPage';
import { RecordDetailPage } from './pages/RecordDetailPage';
import { RecordFormPage } from './pages/RecordFormPage';
import { ProjectSettings } from './pages/ProjectSettings';
import { CompanyDirectory, ProjectDirectory } from './pages/Directory';
import { Settings } from './pages/Settings';
import { NotFound } from './pages/NotFound';
import { Team } from './pages/Team';
import { AuthGate } from './components/Auth';

/** Re-mount forms when the target record changes so their state resets. */
function FormRoute({ mode }: { mode: 'new' | 'edit' }) {
  const { projectId, tool, recordId } = useParams();
  return <RecordFormPage key={`${projectId}/${tool}/${recordId ?? 'new'}`} mode={mode} />;
}

function ProjectSettingsRoute({ mode }: { mode: 'new' | 'edit' }) {
  const { projectId } = useParams();
  return <ProjectSettings key={projectId ?? 'new'} mode={mode} />;
}

function AppRoutes() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<Portfolio />} />
        <Route path="directory" element={<CompanyDirectory />} />
        <Route path="settings" element={<Settings />} />
        <Route path="team" element={<Team />} />
        <Route path="projects/new" element={<ProjectSettingsRoute mode="new" />} />
        <Route path="p/:projectId">
          <Route index element={<ProjectHome />} />
          <Route path="directory" element={<ProjectDirectory />} />
          <Route path="settings" element={<ProjectSettingsRoute mode="edit" />} />
          <Route path=":tool" element={<ToolListPage />} />
          <Route path=":tool/new" element={<FormRoute mode="new" />} />
          <Route path=":tool/:recordId" element={<RecordDetailPage />} />
          <Route path=":tool/:recordId/edit" element={<FormRoute mode="edit" />} />
        </Route>
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
}

// The sandboxed preview build keeps routing in memory; the normal build uses the URL hash
// so every page has a shareable link and the app works from any static host.
const Router = import.meta.env.MODE === 'preview' ? MemoryRouter : HashRouter;

export default function App() {
  return (
    <AuthGate>
      {(team) => (
        <StoreProvider team={team}>
          <Router>
            <AppRoutes />
          </Router>
        </StoreProvider>
      )}
    </AuthGate>
  );
}
