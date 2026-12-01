import { SearchX } from 'lucide-react';
import { Button, EmptyState, Panel } from '../components/ui';

export function NotFound() {
  return (
    <Panel>
      <EmptyState icon={<SearchX size={22} />} title="We couldn't find that" action={<Button to="/" variant="primary">Back to projects</Button>}>
        It may have been deleted, or the link is from another browser.
      </EmptyState>
    </Panel>
  );
}
