// The task board: backlog, doing, done. Tapping a card opens its view, with
// its conversation; the assignee answers there.
import {ArrowLeft, CircleDashed, ListTodo, Plus, Send, UserRound} from "lucide-react";
import {useLayoutEffect, useRef, useState} from "react";
import {Bubble, BubbleContent} from "./components/ui/bubble";
import {Message as MessageRow, MessageAvatar, MessageContent, MessageHeader} from "./components/ui/message";
import {renderMarkdown} from "./markdown";
import {
  assignTask,
  commentTask,
  createTask,
  moveTask,
  type PersonaInfo,
  select,
  type Task,
  type TaskComment,
  type TaskStatus,
} from "./store";
import {Empty, PersonaBadge, tint} from "./app";

type Notify = (text: string, error?: boolean) => void;

const COLUMNS: {status: TaskStatus; title: string}[] = [
  {status: "backlog", title: "Backlog"},
  {status: "doing", title: "Doing"},
  {status: "done", title: "Done"},
];

export function BoardView({
  board,
  personas,
  notify,
}: {
  board: {revision: number; tasks: Task[]};
  personas: PersonaInfo[];
  notify: Notify;
}) {
  const [adding, setAdding] = useState(false);
  const name = (id: string) => personas.find((p) => p.id === id)?.name ?? id;
  if (board.revision < 0) return <Empty icon={ListTodo} title="Opening the board…" />;
  return (
    <div className="page-scroll board-page">
      <div className="board-head">
        <p>Add a task, and the persona it fits claims it.</p>
        <button type="button" className="button small primary" onClick={() => setAdding(true)}>
          <Plus /> New task
        </button>
      </div>
      {adding && <NewTask onDone={() => setAdding(false)} notify={notify} />}
      <div className="board-columns">
        {COLUMNS.map(({status, title}) => {
          const tasks = board.tasks.filter((t) => t.status === status);
          return (
            <section key={status} className="board-column" data-status={status}>
              <header>
                {title} <span className="tab-count">{tasks.length}</span>
              </header>
              {tasks.length === 0 && <p className="empty-copy">Nothing here.</p>}
              {tasks.map((t) => (
                <button key={t.id} type="button" className="task-card" onClick={() => select(`task:${t.id}`)}>
                  <strong>{t.title}</strong>
                  <span className="task-meta">
                    {t.assignee ? (
                      <span className="task-assignee" style={tint(t.assignee, name(t.assignee))}>
                        <PersonaBadge id={t.assignee} name={name(t.assignee)} /> {name(t.assignee)}
                      </span>
                    ) : (
                      <span className="task-assignee unclaimed">
                        <CircleDashed /> Unclaimed
                      </span>
                    )}
                    <span>
                      {t.id} · from {t.reporter === "user" ? "you" : name(t.reporter)}
                      {t.comments > 1 ? ` · ${t.comments - 1} comments` : ""}
                    </span>
                  </span>
                </button>
              ))}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function NewTask({onDone, notify}: {onDone: () => void; notify: Notify}) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    if (!title.trim()) return;
    setSaving(true);
    try {
      const id = await createTask(title.trim(), description.trim());
      notify(`${id} is in the backlog`);
      onDone();
    } catch (error) {
      notify(String((error as Error).message), true);
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="settings-card new-task"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <input autoFocus placeholder="What needs doing?" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
      <textarea placeholder="Details (optional)" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      <div className="card-actions">
        <button type="button" className="button small secondary" onClick={onDone} disabled={saving}>
          Cancel
        </button>
        <button type="submit" className="button small primary" disabled={!title.trim() || saving}>
          Add to backlog
        </button>
      </div>
    </form>
  );
}

export function TaskView({
  view,
  personas,
  notify,
}: {
  view?: {task: Task; comments: TaskComment[]};
  personas: PersonaInfo[];
  notify: Notify;
}) {
  const name = (id: string) => (id === "user" ? "You" : (personas.find((p) => p.id === id)?.name ?? id));
  const act = (work: Promise<unknown>) => work.catch((error) => notify(String((error as Error).message), true));
  if (!view) return <Empty icon={ListTodo} title="Opening the task…" />;
  const {task, comments} = view;
  return (
    <>
      <div className="page-scroll task-page">
        <button type="button" className="button small ghost" onClick={() => select("board")}>
          <ArrowLeft /> Board
        </button>
        <header className="task-header">
          <p className="eyebrow">
            {task.id} · reported by {name(task.reporter)}
          </p>
          <h2>{task.title}</h2>
          {task.description && <div className="markdown" dangerouslySetInnerHTML={{__html: renderMarkdown(task.description)}} />}
          <div className="task-controls">
            <div className="segmented" role="group" aria-label="Status">
              {COLUMNS.map(({status, title}) => (
                <button
                  key={status}
                  type="button"
                  data-active={task.status === status}
                  onClick={() => task.status !== status && act(moveTask(task.id, status))}
                >
                  {title}
                </button>
              ))}
            </div>
            <label className="task-assign">
              Assigned to
              <select value={task.assignee ?? ""} onChange={(e) => e.target.value && act(assignTask(task.id, e.target.value))}>
                {!task.assignee && <option value="">No one yet</option>}
                {personas.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
          </div>
        </header>
        <ol className="task-conversation">
          {comments.map((c) =>
            c.kind === "event" ? (
              <li key={c.n} className="task-event">
                {name(c.from)} · {c.text} · {new Date(c.at).toLocaleString([], {dateStyle: "short", timeStyle: "short"})}
              </li>
            ) : (
              <li key={c.n}>
                {c.from === "user" ? (
                  <MessageRow align="end">
                    <MessageAvatar>
                      <UserRound />
                    </MessageAvatar>
                    <MessageContent>
                      <MessageHeader>You</MessageHeader>
                      <Bubble align="end" variant="tinted">
                        <BubbleContent className="markdown" dangerouslySetInnerHTML={{__html: renderMarkdown(c.text)}} />
                      </Bubble>
                    </MessageContent>
                  </MessageRow>
                ) : (
                  <MessageRow data-persona style={tint(c.from, name(c.from))}>
                    <MessageAvatar>
                      <PersonaBadge id={c.from} name={name(c.from)} />
                    </MessageAvatar>
                    <MessageContent>
                      <MessageHeader>{name(c.from)}</MessageHeader>
                      <Bubble variant="outline">
                        <BubbleContent className="markdown" dangerouslySetInnerHTML={{__html: renderMarkdown(c.text)}} />
                      </Bubble>
                    </MessageContent>
                  </MessageRow>
                )}
              </li>
            ),
          )}
        </ol>
      </div>
      <TaskComposer id={task.id} assignee={task.assignee ? name(task.assignee) : undefined} notify={notify} />
    </>
  );
}

function TaskComposer({id, assignee, notify}: {id: string; assignee?: string; notify: Notify}) {
  const [draft, setDraft] = useState("");
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const t = area.current;
    if (!t) return;
    t.style.height = "auto";
    t.style.height = `${Math.min(t.scrollHeight, 160)}px`;
  }, [draft]);
  const submit = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft("");
    try {
      await commentTask(id, text);
    } catch (error) {
      setDraft(text);
      notify(String((error as Error).message), true);
    }
  };
  return (
    <div className="composer-shell">
      <form
        className="composer-box"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <textarea
          ref={area}
          rows={1}
          value={draft}
          enterKeyHint="send"
          placeholder={assignee ? `Comment… ${assignee} will see it` : "Comment…"}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !matchMedia("(pointer: coarse)").matches) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <button type="submit" className="send-button" title="Send" disabled={!draft.trim()}>
          <Send />
        </button>
      </form>
    </div>
  );
}
