import { afterEach, expect, it, vi } from 'vitest';
import { advanceTask } from '../lib/engine';
import { seedWorkspace } from '../lib/seed';
import { createStore } from '../lib/store';
import { stamp, type ActionRecord, type Artifact, type Message, type Task } from '../lib/types';

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

it.each([
  { assignment: '保存记录并交回文件编号', expected: 'running' },
  { assignment: '保存记录、复读确认内容并交回文件编号', expected: 'failed' },
])('子角色以附件交付编号，独立检查分工中的写入与复读要求：$assignment', async ({assignment, expected}) => {
  vi.stubEnv('OPENAI_API_KEY', 'fixture');
  vi.stubEnv('OPENAI_BASE_URL', 'https://model.example.test/v1');
  vi.stubEnv('ROOST_MODEL', 'fixture');
  const store = await createStore({ dataDir: 'memory://' });
  try {
    await seedWorkspace(store, 'u');
    const task: Task = {
      ...stamp('u', 'handoff-task'), roomId: 'u-welcome', requestId: 'test',
      prompt: '请把记录交给文件助手保存，告诉我结果。', status: 'running',
      stack: [
        { agentId: 'u-research', assignment: '请文件助手整理，汇总结果' },
        { agentId: 'u-files', assignment, input: { summary: '参考资料', facts: [], artifactIds: ['shared', 'missing'] } },
      ],
      turns: 2, maxTurns: 10, cancelRequested: false, evaluation: true,
    };
    await store.put('task', task);
    for (const [id, owner, role, taskId] of [
      ['created', 'u', 'u-files', task.id], ['shared', 'u', 'u-research', 'old'],
      ['other-role', 'u', 'u-calendar', task.id], ['old-file', 'u', 'u-files', 'old'],
      ['other-owner', 'another', 'u-files', task.id],
    ]) {
      await store.put<Artifact>('artifact', {
        ...stamp(owner, id), agentId: role, taskId, name: id + '.txt', path: id + '.txt',
        size: 8, mimeType: 'text/plain',
      });
    }
    await store.put<ActionRecord>('action', {
      ...stamp('u', 'write-1'), taskId: task.id, state: 'completed',
      action: { id: 'write-1', agentId: 'u-files', name: 'file.write', args: {path: 'created.txt', content: '保存记录'} },
      result: {ok: true, output: {path: 'created.txt', size: 12}, artifactIds: ['created']},
    });
    const prompts: {review: boolean; data: Record<string, unknown>}[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
      const body = JSON.parse(options.body);
      const review = !!body.response_format.json_schema.schema.properties.accepted;
      const data = JSON.parse(body.messages.find((m: {role: string}) => m.role === 'user').content);
      prompts.push({ review, data });
      const attached = Array.isArray(data['本回合回复附件']) && data['本回合回复附件'].some((a: {id: string}) => a.id === 'created');
      const actions = data['当前任务执行记录'] as {tool: string; ok: boolean}[];
      const readMissing = assignment.includes('复读') && !actions.some(a => a.tool === 'file.read' && a.ok);
      const accepted = attached && actions.some(a => a.tool === 'file.write' && a.ok) && !readMissing;
      const output = review ? { accepted, reason: readMissing ? '未复读确认内容' : accepted ? '已交回' : '草稿缺少交付编号', check: null, replanReason: null } :
        { kind: 'reply', message: '已保存记录并附上文件。', toolName: null, argsJson: null, targetAgentId: null, deliverable: null, wakeAt: null };
      return Response.json({ id: 'fixture', object: 'chat.completion', created: 1, model: 'fixture',
        choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify(output) }, finish_reason: 'stop' }] });
    }));
    await advanceTask(store, 'u', task.id);
    const review = prompts.find(p => p.review)!.data;
    expect(review['本回合回复附件']).toEqual(expect.arrayContaining([
      { id: 'created', path: 'created.txt' }, { id: 'shared', path: 'shared.txt' },
    ]));
    expect(review['本回合回复附件']).toHaveLength(2);
    const parent = (await store.get<Task>('task', task.id, 'u'))!;
    expect(parent.status).toBe(expected);
    if (expected === 'failed') {
      expect(parent.error).toContain('未复读确认内容');
      expect(parent.stack.at(-1)?.agentId).toBe('u-files');
      return;
    }
    expect(parent.stack.map(frame => frame.agentId)).toEqual(['u-research']);
    expect(parent.stack[0].input?.artifactIds.sort()).toEqual(['created', 'shared']);
    const reply = (await store.list<Message>('message', 'u')).find(m => m.role === 'assistant')!;
    expect(reply.attachments?.sort()).toEqual(['created', 'shared']);
    expect(reply.content).toBe('已保存记录并附上文件。');
  } finally { await store.close(); }
});
