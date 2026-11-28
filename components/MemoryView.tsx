"use client";
import { useEffect, useState } from "react";
import {
  BookOpen,
  CheckCircle2,
  Code2,
  History,
  Lightbulb,
  Loader2,
  Plus,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import type { Agent, Memory } from "../lib/types";
import type { SkillLearning } from "../lib/skill-contract";
import { api, errorMessage, formatTime } from "./api";
import { EmptyState, InlineError, Modal, Spinner } from "./ui";

const labels = {
  episodic: "会话经历",
  semantic: "长期要点",
  procedural: "技能脚本",
};
type LearningRecord = Pick<SkillLearning, "id" | "taskId" | "agentId" | "state" | "reason" | "checks" | "skillId" | "createdAt" | "updatedAt"> & {
  sourceTaskTitle?: string;
  skillName?: string;
};
const learningLabels: Record<SkillLearning["state"], string> = {
  queued: "等待学习",
  summarizing: "正在提炼",
  validating: "正在验证",
  published: "已学会",
  skipped: "已跳过",
  rejected: "未通过验证",
  failed: "学习未完成",
};
const parameterLabels = { string: "文字", number: "数字", boolean: "是或否", array: "列表", object: "对象" };

function SkillUsage({ memory }: { memory: Memory }) {
  const skill = memory.skill;
  if (!skill) return null;
  return <div className="skill-usage">
    <span className={`status-badge ${skill.approved ? "completed" : "waiting_approval"}`}>
      {skill.approved && <CheckCircle2 size={12} />}
      {skill.learned
        ? skill.approved ? "自动验证通过" : "自动技能 · 已停用"
        : skill.approved ? "人工已审核" : "等待人工审核"}
    </span>
    {skill.learned && <p className="muted small">
      {skill.learned.testCount} 项验证通过 · {formatTime(skill.learned.validatedAt)}
    </p>}
    {(skill.parameters || skill.inputDescription || skill.outputDescription || skill.exampleInput) && <details>
      <summary>参数与使用示例</summary>
      {skill.inputDescription && <p className="muted small">输入：{skill.inputDescription}</p>}
      {skill.parameters && <dl className="skill-parameters">
        {skill.parameters.map((parameter) => <div key={parameter.name}>
          <dt><code>{parameter.name}</code> · {parameterLabels[parameter.type]} · {parameter.required ? "必填" : "可选"}</dt>
          <dd>{parameter.description}</dd>
        </div>)}
        {skill.parameters.length === 0 && <p className="muted small">无需额外参数。</p>}
      </dl>}
      {skill.outputDescription && <p className="muted small">输出：{skill.outputDescription}</p>}
      {skill.exampleInput && <><p className="muted small">输入示例</p><pre>{JSON.stringify(skill.exampleInput, null, 2)}</pre></>}
      {skill.learned && <p className="skill-source muted small">来源任务：{skill.learned.sourceTaskIds.join("、")}</p>}
    </details>}
  </div>;
}

function LearningHistory({ records, agents, loading, error }: { records: LearningRecord[]; agents: Agent[]; loading: boolean; error: string }) {
  return <section className="learning-section" aria-labelledby="learning-heading">
    <div className="learning-heading">
      <div><h2 id="learning-heading">自动学习</h2><p className="muted small">从已完成的任务中提炼可复用方法，通过验证后保存为技能。</p></div>
      <span className="muted small">{records.length} 条记录</span>
    </div>
    <InlineError error={error} />
    {loading ? <Spinner label="正在读取学习记录" /> : records.length ? <div className="learning-list">
      {records.map((record) => <article className="learning-item" key={record.id}>
        <div className="learning-item-top">
          <strong>{record.skillName || record.sourceTaskTitle || "任务学习"}</strong>
          <span className={`status-badge ${record.state === "published" ? "completed" : record.state === "failed" || record.state === "rejected" ? "failed" : "queued"}`}>
            {["queued", "summarizing", "validating"].includes(record.state) && <Loader2 size={12} className="spin" />}
            {learningLabels[record.state]}
          </span>
        </div>
        <p className="skill-source muted small">来源任务：{record.sourceTaskTitle ? `${record.sourceTaskTitle} · ` : ""}{record.taskId}</p>
        <div className="learning-item-meta muted small">
          <span>{agents.find((agent) => agent.id === record.agentId)?.name || "助手"}</span>
          <span>{formatTime(record.updatedAt)}</span>
          <span>{record.checks.length ? `${record.checks.filter((check) => check.passed).length} / ${record.checks.length} 项验证通过` : "尚无验证结果"}</span>
        </div>
        {record.reason && <p className="learning-reason">{record.reason}</p>}
        {record.checks.length > 0 && <details>
          <summary>查看验证结果</summary>
          <ul className="learning-checks">
            {record.checks.map((check, index) => <li key={`${check.name}-${index}`}>
              <span>{check.passed ? "通过" : "未通过"} · {check.name}</span>
              {check.error && <p>{check.error}</p>}
            </li>)}
          </ul>
        </details>}
      </article>)}
    </div> : !error && <p className="muted small">还没有学习记录。完成任务后，这里会显示提炼与验证的进度。</p>}
  </section>;
}
export default function MemoryView({
  agents,
  onChange,
}: {
  agents: Agent[];
  onChange: () => void;
}) {
  const [memories, setMemories] = useState<Memory[]>([]);
  const [learning, setLearning] = useState<LearningRecord[]>([]);
  const [learningLoading, setLearningLoading] = useState(true);
  const [learningError, setLearningError] = useState("");
  const [kind, setKind] = useState("all");
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  const [form, setForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [remove, setRemove] = useState<Memory | null>(null);
  const [review, setReview] = useState<Memory | null>(null);
  const [newKind, setNewKind] = useState<"semantic" | "procedural">("semantic");
  const [content, setContent] = useState("");
  const [agentId, setAgentId] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [script, setScript] = useState("");
  const [language, setLanguage] = useState<"python" | "javascript" | "shell">(
    "python",
  );
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    let previous: string | undefined;
    async function loadLearning() {
      try {
        const records = await api<LearningRecord[]>("/api/skill-learning");
        if (!active) return;
        setLearning(records);
        setLearningError("");
        const current = JSON.stringify(records.map((record) => [record.id, record.state, record.updatedAt]));
        if (previous !== undefined && previous !== current && records.some((record) => record.state === "published"))
          setVersion((value) => value + 1);
        previous = current;
      } catch (error) {
        if (active) setLearningError(errorMessage(error));
      } finally {
        if (active) {
          setLearningLoading(false);
          timer = setTimeout(loadLearning, 5000);
        }
      }
    }
    void loadLearning();
    return () => { active = false; clearTimeout(timer); };
  }, []);
  useEffect(() => {
    let active = true;
    const timer = setTimeout(
      async () => {
        setLoading(true);
        try {
          const data = await api<Memory[]>(
            `/api/memories?${new URLSearchParams({ q: query, ...(kind === "all" ? {} : { kind }) })}`,
          );
          if (active) {
            setMemories(data);
            setError("");
          }
        } catch (e) {
          if (active) setError(errorMessage(e));
        } finally {
          if (active) setLoading(false);
        }
      },
      query ? 250 : 0,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [kind, query, version]);
  function refresh() {
    setVersion((v) => v + 1);
    onChange();
  }
  async function save() {
    setBusy(true);
    setError("");
    try {
      await api("/api/memories", {
        method: "POST",
        body:
          newKind === "semantic"
            ? { kind: newKind, content, agentId: agentId || undefined }
            : {
                kind: newKind,
                name,
                description,
                script,
                language,
                agentId: agentId || undefined,
                approved: true,
              },
      });
      setForm(false);
      setContent("");
      setName("");
      setScript("");
      setDescription("");
      refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function consolidate() {
    setBusy(true);
    setNotice("");
    setError("");
    try {
      const result = await api<{ merged?: number; archived?: number }>(
        "/api/memories/consolidate",
        { method: "POST" },
      );
      setNotice(
        `已完成整理${typeof result?.merged === "number" ? `，归并 ${result.merged} 条` : ""}${typeof result?.archived === "number" ? `，归档 ${result.archived} 条` : ""}。`,
      );
      refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function deleteMemory() {
    if (!remove) return;
    setBusy(true);
    try {
      await api(`/api/memories/${encodeURIComponent(remove.id)}`, {
        method: "DELETE",
      });
      setRemove(null);
      refresh();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }
  async function reviewSkill() {
    if (!review?.skill) return;
    setBusy(true);
    setError("");
    try {
      await api(`/api/memories/${encodeURIComponent(review.id)}`, {
        method: "PATCH",
        body: {
          approved: !review.skill.approved,
          expectedUpdatedAt: review.updatedAt,
        },
      });
      setReview(null);
      refresh();
    } catch (error) {
      setError(errorMessage(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="page-content">
      <div className="page-title">
        <div>
          <span className="eyebrow">记住有用的事</span>
          <h1>记忆与技能</h1>
          <p>会话留下经历，长期要点帮助理解你，技能保存可复用的方法。</p>
        </div>
        <div className="button-row">
          <button
            className="button secondary"
            disabled={busy}
            onClick={consolidate}
          >
            <RefreshCw size={16} className={busy ? "spin" : ""} />
            整理记忆
          </button>
          <button
            className="button primary"
            onClick={() => {
              setError("");
              setForm(true);
            }}
          >
            <Plus size={16} />
            添加记忆
          </button>
        </div>
      </div>
      <div className="toolbar">
        <div className="segmented">
          {[
            ["all", "全部"],
            ["episodic", "会话经历"],
            ["semantic", "长期要点"],
            ["procedural", "技能脚本"],
          ].map(([value, label]) => (
            <button
              key={value}
              className={kind === value ? "selected" : ""}
              onClick={() => setKind(value)}
            >
              {label}
            </button>
          ))}
        </div>
        <label className="search-field">
          <Search size={16} />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索记忆"
            aria-label="搜索记忆"
          />
        </label>
      </div>
      <InlineError error={!form && !remove && !review ? error : ""} />
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      {(kind === "all" || kind === "procedural") && <LearningHistory records={learning} agents={agents} loading={learningLoading} error={learningError} />}
      {loading ? (
        <Spinner />
      ) : memories.length ? (
        <div className="memory-grid">
          {memories.map((memory) => (
            <article
              className={`memory-card ${memory.archived ? "archived" : ""}`}
              key={memory.id}
            >
              <div className="card-top">
                <span className="kind-label">
                  {memory.kind === "episodic" ? (
                    <History size={16} />
                  ) : memory.kind === "semantic" ? (
                    <Lightbulb size={16} />
                  ) : (
                    <Code2 size={16} />
                  )}{" "}
                  {labels[memory.kind]}
                  {memory.archived ? " · 已归档" : ""}
                </span>
                <button
                  className="icon-button"
                  aria-label="删除这条记忆"
                  onClick={() => {
                    setError("");
                    setRemove(memory);
                  }}
                >
                  <Trash2 size={15} />
                </button>
              </div>
              {memory.skill && <h3>{memory.skill.name}</h3>}
              <p className="prose">{memory.skill?.description || memory.content}</p>
              {memory.skill && <SkillUsage memory={memory} />}
              {memory.skill && (
                <details>
                  <summary>查看 {memory.skill.language} 脚本</summary>
                  <pre>{memory.skill.script}</pre>
                  <p className="muted small">执行技能时仍会检查操作权限。</p>
                  <button
                    className="button secondary small-button"
                    style={{ marginTop: 10 }}
                    onClick={() => {
                      setError("");
                      setReview(memory);
                    }}
                  >
                    {memory.skill.learned ? "管理自动技能" : memory.skill.approved ? "管理已审阅技能" : "审阅并启用技能"}
                  </button>
                </details>
              )}
              <footer>
                <span>
                  {agents.find((a) => a.id === memory.agentId)?.name ||
                    "共享记忆"}
                </span>
                <span>{formatTime(memory.createdAt)}</span>
              </footer>
              <div className="memory-meta">
                <span>引用 {memory.sourceIds.length} 个来源</span>
                <span>使用 {memory.accessCount} 次</span>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={<BookOpen size={29} />}
          title={query ? "没有找到相关记忆" : "记忆会在使用中积累"}
        >
          可以先记下一条偏好，或者保存一段你希望复用的技能脚本。
        </EmptyState>
      )}
      {form && (
        <Modal
          title="添加记忆"
          onClose={() => {
            if (!busy) setForm(false);
          }}
        >
          <div className="form-stack">
            <label className="field-label">
              类型
              <select
                value={newKind}
                onChange={(e) =>
                  setNewKind(e.target.value as "semantic" | "procedural")
                }
              >
                <option value="semantic">长期要点</option>
                <option value="procedural">技能脚本</option>
              </select>
            </label>
            <label className="field-label">
              可使用的助手
              <select
                value={agentId}
                onChange={(e) => setAgentId(e.target.value)}
              >
                <option value="">全部助手共享</option>
                {agents.map((a) => (
                  <option value={a.id} key={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </label>
            {newKind === "semantic" ? (
              <label className="field-label">
                内容
                <textarea
                  rows={5}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="例如：整理报告时，先给结论，再列来源。"
                />
              </label>
            ) : (
              <>
                <label className="field-label">
                  技能名称
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={100}
                    placeholder="例如：把 CSV 汇总成报告"
                  />
                </label>
                <label className="field-label">
                  用途说明
                  <textarea
                    rows={2}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                  />
                </label>
                <label className="field-label">
                  脚本语言
                  <select
                    value={language}
                    onChange={(e) =>
                      setLanguage(e.target.value as typeof language)
                    }
                  >
                    <option value="python">Python</option>
                    <option value="javascript">JavaScript</option>
                    <option value="shell">Shell</option>
                  </select>
                </label>
                <label className="field-label">
                  脚本内容
                  <textarea
                    className="code-input"
                    rows={9}
                    value={script}
                    onChange={(e) => setScript(e.target.value)}
                    spellCheck={false}
                  />
                </label>
                <p className="muted small">
                  保存表示你已检查这段脚本。运行时仍受文件、发送及命令执行权限限制。
                </p>
              </>
            )}
            <InlineError error={error} />
            <button
              className="button primary"
              disabled={
                busy ||
                (newKind === "semantic"
                  ? !content.trim()
                  : !name.trim() || !description.trim() || !script.trim())
              }
              onClick={save}
            >
              {busy ? (
                <Loader2 className="spin" size={16} />
              ) : (
                <Plus size={16} />
              )}
              保存
            </button>
          </div>
        </Modal>
      )}
      {review?.skill && (
        <Modal
          title={`${review.skill.learned ? "管理技能" : "审阅技能"} ${review.skill.name}`}
          onClose={() => {
            if (!busy) setReview(null);
          }}
          wide
        >
          <p className="muted">{review.skill.description}</p>
          <SkillUsage memory={review} />
          <pre>{review.skill.script}</pre>
          <p className="muted small" style={{ marginTop: 15 }}>
            {review.skill.learned
              ? "启用后助手可请求运行已验证的这个版本；执行时仍会检查操作权限。内容发生修改后需要重新验证。"
              : "确认后助手可请求运行这个版本的技能；命令执行仍要经过相应授权。脚本在此期间发生修改时，需要重新审阅。"}
          </p>
          <InlineError error={error} />
          <button
            className="button primary"
            disabled={busy}
            onClick={reviewSkill}
          >
            {busy ? (
              <Loader2 className="spin" size={16} />
            ) : (
              <Code2 size={16} />
            )}{" "}
            {review.skill.approved ? "暂停使用这个技能" : review.skill.learned ? "启用已验证版本" : "已审阅，允许使用"}
          </button>
        </Modal>
      )}
      {remove && (
        <Modal
          title="删除这条记忆"
          onClose={() => {
            if (!busy) setRemove(null);
          }}
        >
          <p className="prose">{remove.skill?.name || remove.content}</p>
          <p className="muted">
            删除后，助手将不再检索这条记忆。原会话记录仍会保留。
          </p>
          <InlineError error={error} />
          <button
            className="button danger"
            disabled={busy}
            onClick={deleteMemory}
          >
            <Trash2 size={16} />
            确认删除
          </button>
        </Modal>
      )}
    </div>
  );
}
