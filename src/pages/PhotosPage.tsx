import { Camera } from 'lucide-react';
import { useProjectRoute } from '../lib/hooks';
import { EmptyState, PageHeader } from '../components/ui';
import { NotFound } from './NotFound';

/** Project photos: pre-construction, progress and final. (Placeholder until the gallery lands.) */
export default function PhotosPage() {
  const { project } = useProjectRoute();
  if (!project) return <NotFound />;
  return (
    <div>
      <PageHeader eyebrow={`${project.number} · ${project.name}`} icon={<Camera size={28} />} title="Photos" />
      <EmptyState icon={<Camera size={22} />} title="Photos are on the way" />
    </div>
  );
}
