/** Learning one course scene, one explicit learner action at a time. */
import type { PblHistory, PblStudy, PblStudyFrame } from '../runtime/contract/generated/sdk';

import { usage, wholeNumber, type Command, type Values } from './command';
import { EXIT } from './errors';
import { plain, prose } from './output';
import {
  byId,
  confirmed,
  flag,
  hash,
  id,
  number,
  read,
  required,
  text,
  write,
} from './study-command';
import { WORKSPACE_COMMANDS, WORKSPACE_HELP } from './study-workspace';

export const STUDY_HELP = `  studies samples              List the installed project samples
  studies sample               Create a course (--project <name> --version <version>)
  studies project <course> <scene>   Preview the project and find the current study
  studies open <course> <scene>      Open or resume the study and print its id
  studies activity <course> <scene>  Record a visit without starting a study
  studies onboard <id>         Acknowledge the introduction
  studies show <id>            Current revision, stage, messages and actions
  studies follow <id>          Follow snapshots until Ctrl-C (--after <n>)
  studies history <id> <session> --through <n> [--before <n>]
  studies board <id> <session> --seq <n>
  studies file <id> <path>     Read the file and its hash
  studies report <id>          Read the report without requesting analysis
  studies analyze <id>         Request report analysis
  studies reset <id> --yes     Retire the study if allowed

  Learning actions take --revision <n> from "studies show" and optional --locale <locale>:
  studies prepare <id>         Prepare the project environment
  studies begin <id>           Start the stage opening (--resume to resume it)
  studies chat <id> <message>  Send a message
  studies cancel <id>          Stop the observed reply
  studies retry <id>           Retry a teaching turn [--evaluation <id>]
      --session <id> --input <n>  Target a turn for chat, cancel or retry
  studies save <id> <path> <text> --hash <hash>
  studies checkpoint <id>      Checkpoint the saved workspace
  studies decide <id> <decision> <answer> [--rationale <text>]
  studies quiz <id> <answers>  Zero-based option numbers, e.g. 2,0,1
  studies compile <id>         Build the saved project
  studies evaluate <id>        Submit it for formal assessment
  studies repair <id> <evaluation>  Request help with that assessment
  studies next <id>            Confirm progress [--hash <plan-hash>]
${WORKSPACE_HELP}
  All study writes take --key <uuid> to retry the same request.`;

const scene = ['<course>', '<scene>'];
const target = ([courseId, sceneId]: string[]) => ({ courseId, sceneId });
const progress = { revision: text, locale: text };
const turn = { ...progress, session: text, input: text };
const at = (values: Values) => ({
  revision: number(values, 'revision'),
  uiLocale: values.locale as string | undefined,
});
const current = ([id]: string[], values: Values) => ({ id, body: at(values) });

function expectedTurn(values: Values) {
  if (values.session === undefined && values.input === undefined) return;
  return { sessionId: required(values, 'session'), inputSeq: number(values, 'input') };
}

function conversation(entries: PblHistory['conversation']) {
  return entries
    .map(
      ({ speaker, parts }) =>
        `${plain(speaker)}: ${parts.map((p) => p.text ?? `[${p.kind}]`).join('')}`,
    )
    .join('\n');
}

function studyText({ view }: PblStudy) {
  const { state, activeTeachingTurn: turn, evaluation } = view;
  const { milestoneId } = state.position;
  const tests = milestoneId ? state.collected[milestoneId]?.tests : null;
  return [
    `${view.title} (${view.id})   revision ${view.revision}`,
    [state.status, state.position.milestoneId, view.stage.kind, view.role, view.busy && 'busy']
      .filter(Boolean)
      .join(' · '),
    view.environment && `Environment: ${view.environmentId} (${view.environment.state})`,
    view.files.length && `Files: ${view.files.join(', ')}`,
    ...(view.conversation?.length
      ? [conversation(view.conversation)]
      : view.messages.map((m) => `${m.role}: ${m.text}`)),
    ...(view.conversationHistory?.map(
      (page) => `History: ${page.role}  ${page.sessionId} --through ${page.through}`,
    ) ?? []),
    ...view.decisions.flatMap((d) => [
      `${d.id}: ${d.prompt}${d.requiresRationale ? ' (rationale required)' : ''}`,
      ...d.options.map((o) => `  ${o.id}  ${o.label}`),
    ]),
    ...view.questions.flatMap((q) => [q.q, ...q.options.map((o, i) => `  ${i}  ${o}`)]),
    view.planApprovalHash && `Plan hash: ${view.planApprovalHash}`,
    turn && `Turn: --session ${turn.sessionId} --input ${turn.inputSeq}`,
    evaluation &&
      `Assessment: ${evaluation.id}  ${evaluation.state}\n${evaluation.stdout}\n${evaluation.stderr}`,
    tests && `Result: ${tests.id}  ${tests.status}\n${tests.publicFeedback ?? ''}`,
    view.repairAction && `Repair: ${view.repairAction.evaluationId}`,
    view.reportAvailable && 'Report available',
    `Actions: ${view.actions.join(', ') || '-'}`,
  ]
    .filter(Boolean)
    .join('\n');
}

const follow: Command = {
  resource: 'study',
  arguments: id,
  options: { after: text },
  async run({ connection, out }, [id], values) {
    const frames = connection.frames<PblStudyFrame>(
      (client, afterSeq, options) => client.streamPblStudyEvents({ id, afterSeq }, options),
      wholeNumber(values, 'after') ?? 0,
    );
    for await (const frame of frames) {
      if (out.json) out.result(frame, '');
      else if (frame.type === 'snapshot') out.result(frame, prose(studyText(frame)));
    }
    return EXIT.ok;
  },
};

export const STUDY_COMMANDS: Record<string, Command> = {
  'studies samples': read(
    [],
    {},
    () => ({}),
    (c) => c.listPblSamples,
    ({ samples }) =>
      samples
        .map(({ ref, language, title }) => `${ref.id}  ${ref.version}  ${language}  ${title}`)
        .join('\n'),
  ),
  'studies sample': write(
    [],
    { project: text, version: text },
    (_, values, key) => ({
      body: {
        id: `pbl-${key}`,
        project:
          values.project === undefined && values.version === undefined
            ? undefined
            : { id: required(values, 'project'), version: required(values, 'version') },
      },
    }),
    (c) => c.createPblSample,
  ),
  'studies project': read(
    scene,
    {},
    target,
    (c) => c.getPblProject,
    ({ hero, studyId }) =>
      [hero.title, hero.description, studyId && `Study: ${studyId}`].filter(Boolean).join('\n'),
  ),
  'studies open': write(
    scene,
    {},
    (args) => ({ body: target(args) }),
    (c) => c.openPblStudy,
  ),
  'studies activity': write(
    scene,
    {},
    (args) => ({ body: target(args) }),
    (c) => c.recordPblActivity,
  ),
  'studies onboard': write(id, {}, byId, (c) => c.completePblOnboarding),
  'studies show': read(id, {}, byId, (c) => c.getPblStudy, studyText),
  'studies follow': follow,
  'studies history': read(
    [...id, '<session>'],
    { through: text, before: text },
    ([id, sessionId], v) => ({
      id,
      sessionId,
      through: number(v, 'through'),
      before: wholeNumber(v, 'before'),
    }),
    (c) => c.getPblHistory,
    (page) =>
      conversation(page.conversation) +
      (page.nextBefore === null ? '' : `\nEarlier: --before ${page.nextBefore}`),
  ),
  'studies board': read(
    [...id, '<session>'],
    { seq: text },
    ([id, boardSession], v) => ({
      id,
      boardSession,
      seq: v.seq === '-1' ? -1 : number(v, 'seq'),
    }),
    (c) => c.getPblBoard,
    (board) => JSON.stringify(board, null, 2),
  ),
  'studies file': read(
    [...id, '<path>'],
    {},
    ([id, path]) => ({ id, path }),
    (c) => c.getPblFile,
    (file) => `Hash: ${file.hash}\n${file.text}`,
  ),
  'studies report': read(
    id,
    {},
    byId,
    (c) => c.getPblReport,
    ({ project, analysis, milestones }) =>
      [
        project.title,
        ...milestones.map((m) => `${m.title}: ${m.status}`),
        analysis?.status,
        ...(analysis?.findings.map((f) => `${f.title}: ${f.detail}`) ?? []),
      ]
        .filter(Boolean)
        .join('\n'),
  ),
  'studies analyze': write(id, {}, byId, (c) => c.requestPblReport),
  'studies reset': write(
    id,
    { yes: flag },
    (args, v) => {
      confirmed(v);
      return byId(args);
    },
    (c) => c.resetPblStudy,
  ),

  'studies prepare': write(id, progress, current, (c) => c.preparePblStudy),
  'studies begin': write(
    id,
    { ...progress, resume: flag },
    ([id], v) => ({
      id,
      body: { ...at(v), resumeOpening: v.resume ? (true as const) : undefined },
    }),
    (c) => c.beginPblStudy,
  ),
  'studies chat': write(
    [...id, '<message>'],
    turn,
    ([id, text], v) => ({
      id,
      body: { ...at(v), text, expectedTurn: expectedTurn(v) },
    }),
    (c) => c.chatPblStudy,
  ),
  'studies cancel': write(
    id,
    turn,
    ([id], v) => ({
      id,
      body: { ...at(v), expectedTurn: expectedTurn(v) },
    }),
    (c) => c.cancelPblStudy,
  ),
  'studies retry': write(
    id,
    { ...turn, evaluation: text },
    ([id], v) => ({
      id,
      body: {
        ...at(v),
        expectedTurn: expectedTurn(v),
        evaluationId: v.evaluation as string | undefined,
      },
    }),
    (c) => c.retryPblStudy,
  ),
  'studies save': write(
    [...id, '<path>', '<text>'],
    { ...progress, hash: text },
    ([id, path, text], v) => ({
      id,
      body: { ...at(v), path, text, expectedHash: hash(v) },
    }),
    (c) => c.savePblStudy,
  ),
  'studies checkpoint': write(id, progress, current, (c) => c.checkpointPblStudy),
  'studies decide': write(
    [...id, '<decision>', '<answer>'],
    { ...progress, rationale: text },
    ([id, decisionId, chosen], v) => ({
      id,
      body: { ...at(v), decisionId, chosen, rationale: v.rationale as string | undefined },
    }),
    (c) => c.decidePblStudy,
  ),
  'studies quiz': write(
    [...id, '<answers>'],
    progress,
    ([id, answers], v) => {
      if (!/^\d{1,9}(,\d{1,9})*$/.test(answers))
        throw usage('Give the option numbers as a list, e.g. 2,0,1');
      return { id, body: { ...at(v), answers: answers.split(',').map(Number) } };
    },
    (c) => c.quizPblStudy,
  ),
  'studies compile': write(id, progress, current, (c) => c.compilePblStudy),
  'studies evaluate': write(id, progress, current, (c) => c.evaluatePblStudy),
  'studies repair': write(
    [...id, '<evaluation>'],
    progress,
    ([id, evaluationId], v) => ({
      id,
      body: { ...at(v), evaluationId },
    }),
    (c) => c.repairPblStudy,
  ),
  'studies next': write(
    id,
    { ...progress, hash: text },
    ([id], v) => ({
      id,
      body: { ...at(v), expectedHash: v.hash === undefined ? undefined : hash(v) },
    }),
    (c) => c.nextPblStudy,
  ),
  ...WORKSPACE_COMMANDS,
};
