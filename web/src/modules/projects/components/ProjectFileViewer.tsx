import { EditorArea } from '@/modules/editor/components/EditorArea';

export function ProjectFileViewer({ hideTabs = false }: { hideTabs?: boolean }) {
  return <EditorArea hideTabs={hideTabs} />;
}
