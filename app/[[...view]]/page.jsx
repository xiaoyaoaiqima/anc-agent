import { notFound } from 'next/navigation';
import { AccountGate, RunInspector, WorkspaceHeader, WorkspaceSidebar } from '../workspace-shell.jsx';
import { BrandChat, KnowledgeLibrary, NovelChat, ProductionHandoff, SkillLibrary } from '../workspace-panels.jsx';
import { MaterialReader, SettingsDialog, SkillEditor } from '../workspace-dialogs.jsx';
import { parseWorkspaceRoute } from '../workspace-routes.js';
import { WorkspaceBoot } from '../workspace-boot.jsx';

export default async function WorkspacePage({ params }) {
  const { view = [] } = await params;
  if (!parseWorkspaceRoute(view.join('/'))) notFound();

  return (
    <>
      <WorkspaceHeader />
      <AccountGate />
      <main id="workspace" hidden>
        <WorkspaceSidebar />
        <BrandChat />
        <NovelChat />
        <SkillLibrary />
        <KnowledgeLibrary />
        <ProductionHandoff />
        <RunInspector />
      </main>
      <MaterialReader />
      <SettingsDialog />
      <SkillEditor />
      <div id="notice" role="status" hidden />
      <WorkspaceBoot />
    </>
  );
}
