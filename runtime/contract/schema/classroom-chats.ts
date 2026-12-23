import { Type, type Static } from 'typebox';
import { CaughtUpFrame, ResyncFrame } from './common';
import { CourseId } from './courses';

export const ClassroomChatId = Type.String({ minLength: 1 });
const closed = { additionalProperties: false };
const question = Type.String({ pattern: '\\S' });
const revision = Type.Integer({
  minimum: 1,
  description: 'One-based conversation sequence. Zero is reserved for the initial read cursor.',
});
const source = {
  seq: revision,
  event: Type.Integer({
    minimum: 0,
    description:
      'Zero-based event index in the original record at seq. Filtering private events leaves gaps.',
  }),
};

export const ClassroomChatPosition = Type.Object(
  {
    ...source,
    offset: Type.Integer({
      minimum: 0,
      description:
        'UTF-16 units displayed within the source fragment, ending on a code point boundary.',
    }),
  },
  closed,
);
export type ClassroomChatPosition = Static<typeof ClassroomChatPosition>;

const position = Type.Union([ClassroomChatPosition, Type.Null()], {
  description:
    'Last displayed position, or null before display starts. Receiving events does not advance it.',
});
const expected = {
  turnSeq: Type.Integer({
    minimum: 1,
    description: 'Sequence that opened this turn. Resuming preserves it.',
  }),
  controlSeq: Type.Integer({
    minimum: 1,
    description:
      'Sequence of the latest control change. Output, heartbeats and progress do not advance it.',
  }),
};

export const StartClassroomChatBody = Type.Object({ courseId: CourseId, question }, closed);
export type StartClassroomChatBody = Static<typeof StartClassroomChatBody>;
export const AskClassroomChatBody = Type.Object({ ...expected, position, question }, closed);
export type AskClassroomChatBody = Static<typeof AskClassroomChatBody>;
export const StopClassroomChatBody = Type.Object({ ...expected, position }, closed);
export type StopClassroomChatBody = Static<typeof StopClassroomChatBody>;
export const ResumeClassroomChatBody = Type.Object(expected, closed);
export type ResumeClassroomChatBody = Static<typeof ResumeClassroomChatBody>;

export const ClassroomChatFragment = Type.Object(
  {
    ...source,
    messageId: Type.String({ minLength: 1 }),
    text: Type.String(),
  },
  closed,
);
export type ClassroomChatFragment = Static<typeof ClassroomChatFragment>;

const state = {
  id: ClassroomChatId,
  seq: revision,
  ...expected,
  status: Type.Union([
    Type.Literal('running'),
    Type.Literal('stopped'),
    Type.Literal('interrupted'),
    Type.Literal('generated'),
  ]),
  position,
};

export const ClassroomChatSnapshot = Type.Object(
  {
    ...state,
    courseId: CourseId,
    question,
    fragments: Type.Array(ClassroomChatFragment, {
      description:
        'Current turn through seq. A stopped turn contains only text through position, with the final fragment clipped at offset. Null on a stopped turn means no answer text.',
    }),
  },
  closed,
);
export type ClassroomChatSnapshot = Static<typeof ClassroomChatSnapshot>;

const phase = Type.Union([Type.Literal('backlog'), Type.Literal('live')]);

export const ClassroomChatEvent = Type.Union([
  Type.Object(
    {
      type: Type.Literal('turn_started'),
      phase,
      id: ClassroomChatId,
      seq: revision,
      ...expected,
      question,
      previousPosition: Type.Union([ClassroomChatPosition, Type.Null()], {
        description:
          'Final display cutoff of the preceding turn. Null on the first question or when no prior answer text was displayed.',
      }),
    },
    {
      ...closed,
      description:
        'First question or replacement. The new turn starts running with no displayed text and seq = turnSeq = controlSeq.',
    },
  ),
  Type.Object(
    {
      ...state,
      type: Type.Literal('turn'),
      phase,
      fragments: Type.Array(ClassroomChatFragment, {
        description:
          'All new text in this change, in playback order. Empty for state-only changes.',
      }),
    },
    closed,
  ),
]);
export type ClassroomChatEvent = Static<typeof ClassroomChatEvent>;

export const ClassroomChatStreamFrame = Type.Union([
  ClassroomChatEvent,
  CaughtUpFrame,
  ResyncFrame,
]);
export type ClassroomChatStreamFrame = Static<typeof ClassroomChatStreamFrame>;
