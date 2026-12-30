import { useEffect } from 'react';
import { ClipboardList } from 'lucide-react';
import { ProjectFileViewer } from '@/modules/projects/components/ProjectFileViewer';
import { useEditorStore } from '@/modules/editor/store';
import { editorModelService } from '@/modules/editor/monaco/modelService';
import { useProjectsStore } from '@/modules/projects/store';
import { useTasksStore } from '../store';
import { TaskCardHeader } from './TaskCardHeader';

export function TasksMainView() {
  const activeProjectId = useProjectsStore((state) => state.activeProjectId);
  const tasks = useTasksStore((state) => state.tasks);
  const selectedTaskId = useTasksStore((state) => state.selectedTaskId);
  const loadTasks = useTasksStore((state) => state.load);
  const selectTask = useTasksStore((state) => state.selectTask);
  const applyLiveTaskContent = useTasksStore((state) => state.applyLiveTaskContent);
  const tabs = useEditorStore((state) => state.tabs);
  const activeUri = useEditorStore((state) => state.activeUri);
  const activeTab = tabs.find((tab) => tab.uri === activeUri) ?? null;

  useEffect(() => {
    void loadTasks(activeProjectId);
  }, [activeProjectId, loadTasks]);

  const selectedTask = tasks.find((task) => task.id === selectedTaskId) ?? null;

  // Если в редакторе активен файл задачи (например, открыт вкладкой), синхронизируем выбор.
  useEffect(() => {
    const relativePath = activeTab?.relativePath ?? null;
    if (!relativePath || !relativePath.startsWith('.task-manager/')) return;
    const task = tasks.find((item) => item.path === relativePath);
    if (task && task.id !== selectedTaskId) {
      void selectTask(task.id, { openFile: false });
    }
  }, [activeTab?.relativePath, tasks, selectedTaskId, selectTask]);

  const activeTask =
    selectedTask && activeTab && activeTab.relativePath === selectedTask.path
      ? selectedTask
      : null;

  const liveTaskId = activeTask?.id ?? null;
  const liveTaskUri = activeTask ? activeUri : null;

  // Живое обновление метаданных шапки/списка при правке md-файла задачи.
  useEffect(() => {
    if (!liveTaskId || !liveTaskUri) return;
    const apply = (content: string) => {
      applyLiveTaskContent(liveTaskId, content);
    };
    const model = editorModelService.getModel(liveTaskUri);
    if (model) apply(model.getValue());
    let timer: number | null = null;
    const off = editorModelService.onDidChangeContent((event) => {
      if (event.uri !== liveTaskUri) return;
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = null;
        apply(event.model.getValue());
      }, 120);
    });
    return () => {
      off();
      if (timer !== null) window.clearTimeout(timer);
    };
  }, [liveTaskId, liveTaskUri, applyLiveTaskContent]);

  if (!selectedTask) {
    return (
      <div
        data-tasks-view="true"
        className="flex h-full items-center justify-center bg-[#1e1f22] p-6"
      >
        <div className="max-w-md text-center">
          <ClipboardList size={30} className="mx-auto mb-3 text-slate-600" />
          <div className="text-sm font-medium text-slate-300">Задача не выбрана</div>
          <p className="mt-1.5 text-xs leading-relaxed text-slate-500">
            Выберите задачу в списке слева или создайте новую:{' '}
            <span className="rounded bg-white/5 px-1 font-mono text-slate-300">Shift+Insert</span>.
          </p>
        </div>
      </div>
    );
  }

  if (!activeTask) {
    return (
      <div
        data-tasks-view="true"
        className="flex h-full min-h-0 min-w-0 flex-col bg-[#1e1f22]"
      >
        {activeTab ? (
          <ProjectFileViewer />
        ) : (
          <div className="flex flex-1 items-center justify-center p-6 text-sm text-slate-500">
            Выберите задачу слева, чтобы открыть её карточку.
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      data-tasks-view="true"
      className="flex h-full min-h-0 min-w-0 flex-col bg-[#1e1f22]"
    >
      <TaskCardHeader task={activeTask} />
      <div className="min-h-0 flex-1 overflow-hidden">
        <ProjectFileViewer />
      </div>
    </div>
  );
}
