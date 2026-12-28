import type { CSSProperties } from "react";
import { useStep } from "../control-size.js";
import { useSay } from "../texts.js";
import type { TaskNotification } from "./chat-blocks.js";
import type { Task, TaskState } from "./chat-protocol.js";
import { TASK_NOTIFICATION_TEXTS } from "./chat-tasks.js";

/** The text naming a task's state. */
export const TASK_STATE_TEXTS: Record<TaskState, string> = {
  running: "chatTaskRunning",
  completed: "chatTaskCompleted",
  failed: "chatTaskFailed",
  cancelled: "chatTaskCancelled",
};

/** The line standing where the model was told that background tasks ended. */
export function TaskNotifications({
  told,
  index,
  measure,
  style,
}: {
  told: readonly TaskNotification[];
  /** Where it is a row of the transcript's own. */
  index?: number;
  measure?: (element: Element | null) => void;
  style?: CSSProperties;
}) {
  const say = useSay();
  return (
    <div data-telo-part="chat-task-notification" role="presentation" data-index={index} ref={measure} style={style}>
      {told.map((each, at) => (
        <span key={at}>{say(TASK_NOTIFICATION_TEXTS[each.state], { name: each.name })}</span>
      ))}
    </div>
  );
}

/** The tasks still at work, each with the button stopping it; nothing while there are none. */
export function RunningTasks({ tasks, stopping, onStop }: { tasks: readonly Task[]; stopping: ReadonlySet<string>; onStop: (task: string) => void }) {
  const step = useStep();
  const say = useSay();
  if (tasks.length === 0) return null;
  return (
    <div data-telo-part="chat-tasks">
      {tasks.map((task) => (
        <div key={task.id} data-telo-part="chat-task">
          <span id={`telo-${task.id}`}>{task.name}</span>
          <span data-telo-part="chat-task-status" data-status={task.state}>
            {say(TASK_STATE_TEXTS[task.state])}
          </span>
          <button data-telo-part="chat-task-stop" data-size={step} type="button" aria-describedby={`telo-${task.id}`} disabled={stopping.has(task.id)} onClick={() => onStop(task.id)}>
            {say("chatTaskStop")}
          </button>
        </div>
      ))}
    </div>
  );
}
