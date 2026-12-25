import { TasksPage } from "../../components/panels/TasksPage";
import type { AppController } from "../useAppController";

export function TasksModal({ app }: { app: AppController }) {
  const { confirmAction, instances, modal, setError, setNotice, setTaskDraft, setTaskList, taskDraft, taskList } = app;
  return (
<>
{modal === "tasks" && (
              <TasksPage
                tasks={taskList}
                servers={instances.map((one) => ({ id: one.id, name: one.name, core: one.core, version: one.version, far: !!one.remoteHost || !!one.panelHost }))}
                draft={taskDraft}
                onDraft={setTaskDraft}
                onChanged={setTaskList}
                onNotice={setNotice}
                onError={setError}
                confirm={confirmAction}
              />
            )}
</>
  );
}
