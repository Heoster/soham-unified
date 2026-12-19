/**
 * Exam data the study agents plan against.
 *
 * ── Why this is data and not prompt text ───────────────────────────────────
 *
 * A Class 12 coach is only useful if it knows what chapters exist and how marks
 * are earned. That knowledge is structured, so it lives in a typed record the
 * agent reads — not in a paragraph of prose a smaller model has to re-derive on
 * every turn. Two consequences worth naming:
 *
 *   • The planner can mention the *right* unit ("write the Ray Optics revision
 *     from units 9–10 of the Physics list"), which is what stops a study plan
 *     from being generic advice.
 *   • It is reviewable. Every list below is a data edit, not a prompt rewrite,
 *     so a teacher can correct a chapter without touching the harness.
 *
 * ── The honesty rule ──────────────────────────────────────────────────────
 *
 * Syllabi move. CBSE drops units, renames sections and reworks internal
 * assessment most years, so nothing here is presented as final: `verify` travels
 * with the data, the agent is told to confirm specifics with `web_search`, and
 * every plan is required to name the paper year it was written against. A study
 * plan built on a stale chapter list is worse than no plan, because it looks
 * authoritative.
 */

export interface SyllabusUnit {
  name: string;
  /** What the examiner rewards in this unit, when there is one thing to say. */
  focus?: string;
}

export interface SubjectSyllabus {
  subject: string;
  stream: 'science' | 'commerce' | 'humanities' | 'core';
  /** Weight in the final result, where the board publishes a split. */
  assessment: string;
  units: SyllabusUnit[];
  /** Mistakes that cost marks in this subject specifically. */
  traps: string[];
}

export interface Curriculum {
  id: string;
  label: string;
  exam: string;
  /** Who the plan is written for, in one line. */
  audience: string;
  /** How the paper is built. */
  pattern: string[];
  /** How to study and answer. Order is the order to teach it in. */
  strategy: string[];
  subjects: SubjectSyllabus[];
  verify: string;
}

const BOARD_VERIFY =
  'Chapters and weightings are the NCERT/CBSE Class 12 lists as of the 2026–27 session. ' +
  'CBSE reworks units and internal assessment most years — confirm the current syllabus ' +
  'for the exact subject code with web_search before treating any unit list as final.';

/**
 * CBSE Class 12.
 *
 * The unit lists follow the NCERT textbooks students actually have, because that
 * is what the paper is set from. Marks are stated as the board states them
 * (theory + internal), never as a guess at chapter-level weightage.
 */
export const BOARD12: Curriculum = {
  id: 'cbse-12',
  label: 'CBSE Class 12',
  exam: 'CBSE Senior Secondary (Class 12) board examination',
  audience: 'a Class 12 student sitting the board exam this session, most likely preparing without a tutor',
  pattern: [
    'Most subjects: 80 marks theory + 20 marks internal assessment (projects, practicals, periodic tests).',
    'Theory paper is 3 hours, with 15 minutes of reading time before writing starts.',
    'Papers are split into Sections A–E: objective/MCQ, very short answer, short answer, long answer, and case-study or source-based questions.',
    'Competency-focused questions (case studies, source-based, reasoning) carry roughly half the paper in most subjects — they are not the "extra" questions.',
    'Internal choice ("OR") appears in the long-answer sections; attempting both halves scores only the first.',
    'Practical subjects (Physics, Chemistry, Biology, CS, Applied Maths) add a 30-mark practical exam that is separately reported.',
  ],
  strategy: [
    'Read the whole paper in the 15-minute reading time and mark the questions you can answer completely — attempt those first. Boards reward completion, not chronology.',
    'Answer length by marks: 1 mark = one line, 2 marks = two distinct points, 3 marks = 60–80 words, 5 marks = 120–150 words or a labelled diagram plus explanation. Writing a 5-mark essay for a 2-mark question wastes the clock.',
    'Use the marks as a checklist: a 3-mark question usually wants three separate things, so number them (i), (ii), (iii). Examiners mark per point.',
    'Draw diagrams with a pencil, label them, and give the figure a caption. An unlabelled ray diagram scores near zero even when the physics is right.',
    'In numericals, write the formula, then the substitution, then the unit. Method marks survive an arithmetic slip.',
    'For case studies, quote the data given in the passage before interpreting it. The examiner is checking whether you read it.',
    'Revise by recall, not re-reading: close the book, write the derivation or the definition, then check. Re-reading produces a feeling of knowing that does not survive the paper.',
    'Work previous-year papers under a timer, then mark them yourself against the marking scheme. The gap between what you wrote and what the scheme wanted is the syllabus you have not learned.',
    'Keep one "mistake log" per subject: every error gets one line, why it happened, and the fix. Re-read the log the night before the exam instead of the textbook.',
    'Build the plan backwards from the exam date: new material first, then one full revision, then two weeks of papers plus mistake-log review.',
  ],
  subjects: [
    {
      subject: 'Physics',
      stream: 'science',
      assessment: '70 theory + 30 practical',
      units: [
        { name: 'Electric charges and fields', focus: 'Gauss\'s law applications' },
        { name: 'Electrostatic potential and capacitance' },
        { name: 'Current electricity', focus: 'Kirchhoff problems, potentiometer' },
        { name: 'Moving charges and magnetism', focus: 'Biot–Savart, Ampere, cyclotron' },
        { name: 'Magnetism and matter' },
        { name: 'Electromagnetic induction' },
        { name: 'Alternating current', focus: 'LCR phasors, resonance, power factor' },
        { name: 'Electromagnetic waves' },
        { name: 'Ray optics and optical instruments', focus: 'lens/mirror formula sign conventions' },
        { name: 'Wave optics', focus: 'Young\'s double slit, diffraction' },
        { name: 'Dual nature of radiation and matter' },
        { name: 'Atoms' },
        { name: 'Nuclei', focus: 'binding energy curve, decay law' },
        { name: 'Semiconductor electronics', focus: 'diode, rectifier, transistor basics' },
      ],
      traps: [
        'Sign convention in optics — state the convention once at the top of the answer.',
        'Missing units in numericals, or writing the answer without the direction for vectors.',
        'Deriving the wrong formula because the question said "hence" and wanted the general case first.',
        'Skipping the graph — many 3-mark questions are graph + one-line inference.',
      ],
    },
    {
      subject: 'Chemistry',
      stream: 'science',
      assessment: '70 theory + 30 practical',
      units: [
        { name: 'Solutions', focus: 'colligative properties, Raoult\'s law' },
        { name: 'Electrochemistry', focus: 'Nernst equation, conductance' },
        { name: 'Chemical kinetics', focus: 'order, integrated rate laws, Arrhenius' },
        { name: 'The d- and f-block elements' },
        { name: 'Coordination compounds', focus: 'CFT, isomerism, nomenclature' },
        { name: 'Haloalkanes and haloarenes' },
        { name: 'Alcohols, phenols and ethers' },
        { name: 'Aldehydes, ketones and carboxylic acids' },
        { name: 'Amines' },
        { name: 'Biomolecules' },
      ],
      traps: [
        'Writing reaction equations without conditions or state symbols in organic chemistry.',
        'Confusing SN1/SN2 outcomes — the question usually turns on the substrate and the solvent.',
        'Forgetting to balance the cell reaction before applying the Nernst equation.',
        'Naming compounds by an older IUPAC convention than the one the marking scheme uses.',
      ],
    },
    {
      subject: 'Mathematics',
      stream: 'science',
      assessment: '80 theory + 20 internal',
      units: [
        { name: 'Relations and functions' },
        { name: 'Inverse trigonometric functions' },
        { name: 'Matrices' },
        { name: 'Determinants', focus: 'properties, solving systems' },
        { name: 'Continuity and differentiability' },
        { name: 'Application of derivatives', focus: 'maxima–minima word problems' },
        { name: 'Integrals', focus: 'standard forms, partial fractions, by parts' },
        { name: 'Application of integrals', focus: 'area between curves' },
        { name: 'Differential equations' },
        { name: 'Vector algebra' },
        { name: 'Three-dimensional geometry' },
        { name: 'Linear programming' },
        { name: 'Probability', focus: 'Bayes, binomial, random variables' },
      ],
      traps: [
        'Skipping the "verify the result" line in continuity and differentiability questions.',
        'Dropping the constant of integration, or writing +C inconsistently.',
        'Not stating the region or the corner points in linear programming — the graph is the answer.',
        'Losing method marks by collapsing steps; the scheme awards each step.',
      ],
    },
    {
      subject: 'Biology',
      stream: 'science',
      assessment: '70 theory + 30 practical',
      units: [
        { name: 'Sexual reproduction in flowering plants' },
        { name: 'Human reproduction' },
        { name: 'Reproductive health' },
        { name: 'Principles of inheritance and variation', focus: 'pedigrees, Mendel\'s laws' },
        { name: 'Molecular basis of inheritance', focus: 'transcription, translation, lac operon' },
        { name: 'Evolution' },
        { name: 'Human health and disease' },
        { name: 'Microbes in human welfare' },
        { name: 'Biotechnology: principles and processes' },
        { name: 'Biotechnology and its applications' },
        { name: 'Organisms and populations' },
        { name: 'Ecosystem' },
        { name: 'Biodiversity and conservation' },
      ],
      traps: [
        'Diagrams without labels — every reproductive and molecular diagram must be labelled.',
        'Writing "more" where the question wants a named term (dominance vs co-dominance).',
        'Mixing up stages in the lac operon or in meiosis.',
        'Answering ecology questions in generalities instead of naming the interaction.',
      ],
    },
    {
      subject: 'Accountancy',
      stream: 'commerce',
      assessment: '80 theory + 20 internal',
      units: [
        { name: 'Accounting for partnership firms: fundamentals' },
        { name: 'Goodwill: nature and valuation' },
        { name: 'Change in profit-sharing ratio' },
        { name: 'Admission of a partner' },
        { name: 'Retirement and death of a partner' },
        { name: 'Dissolution of a partnership firm' },
        { name: 'Accounting for share capital' },
        { name: 'Issue and redemption of debentures' },
        { name: 'Financial statements of a company' },
        { name: 'Analysis of financial statements (ratios)' },
        { name: 'Cash flow statement' },
      ],
      traps: [
        'Unbalanced revaluation accounts — check the two sides before moving on.',
        'Missing the sacrificing ratio in admission questions; it is the first line of working.',
        'Formatting: a balance sheet without headings loses presentation marks that were free.',
        'Confusing "premium on redemption" with "discount on issue" reserves in debentures.',
      ],
    },
    {
      subject: 'Business Studies',
      stream: 'commerce',
      assessment: '80 theory + 20 internal',
      units: [
        { name: 'Nature and significance of management' },
        { name: 'Principles of management' },
        { name: 'Business environment' },
        { name: 'Planning' },
        { name: 'Organising' },
        { name: 'Staffing' },
        { name: 'Directing' },
        { name: 'Controlling' },
        { name: 'Financial management' },
        { name: 'Financial markets' },
        { name: 'Marketing management' },
        { name: 'Consumer protection' },
      ],
      traps: [
        'Answering case studies with the definition only — the marks are for applying it to the case.',
        'Writing one long paragraph where the question asks for "any four" distinct points.',
        'Not naming the function (planning, organising, …) at the start of the answer.',
        'Quoting the Consumer Protection Act without the year or the forum hierarchy when asked.',
      ],
    },
    {
      subject: 'Economics',
      stream: 'commerce',
      assessment: '80 theory + 20 internal',
      units: [
        { name: 'National income and related aggregates' },
        { name: 'Money and banking' },
        { name: 'Determination of income and employment' },
        { name: 'Government budget and the economy' },
        { name: 'Balance of payments' },
        { name: 'Development experience of India (1947–90)' },
        { name: 'Economic reforms since 1991' },
        { name: 'Current challenges facing the Indian economy' },
        { name: 'Human capital formation, rural development, employment' },
        { name: 'Environment and sustainable development' },
      ],
      traps: [
        'Arithmetic in national income without showing the working — the steps are the marks.',
        'Confusing micro and macro reasoning in one answer.',
        'Giving opinions on policy where the question asks for an explanation of it.',
        'Ignoring the data given in the passage for the "read the table" questions.',
      ],
    },
    {
      subject: 'Political Science',
      stream: 'humanities',
      assessment: '80 theory + 20 internal',
      units: [
        { name: 'The end of bipolarity' },
        { name: 'US hegemony in world politics' },
        { name: 'Contemporary centres of power' },
        { name: 'South Asia in post-Cold War era' },
        { name: 'International organisations' },
        { name: 'Security in the contemporary world' },
        { name: 'Environment and natural resources' },
        { name: 'Globalisation' },
        { name: 'Challenges of nation building' },
        { name: 'Era of one-party dominance' },
        { name: 'Planning and development' },
        { name: 'India\'s foreign policy' },
        { name: 'Parties and the party system' },
        { name: 'Democratic resurgence and regional aspirations' },
        { name: 'Crisis of the democratic order' },
        { name: 'Recent developments in Indian politics' },
      ],
      traps: [
        'Narrating events without answering the "why" the question asks.',
        'Mixing up chapter dates — timelines are the most reliable marks in this paper.',
        'Ignoring the cartoon/source-based questions; they are worth a whole section.',
      ],
    },
    {
      subject: 'History',
      stream: 'humanities',
      assessment: '80 theory + 20 internal',
      units: [
        { name: 'Bricks, beads and bones: the Harappan civilisation' },
        { name: 'Kings, farmers and towns: early states and economies' },
        { name: 'Kinship, caste and class: early societies' },
        { name: 'Thinkers, beliefs and buildings: cultural developments' },
        { name: 'Through the eyes of travellers' },
        { name: 'Bhakti–Sufi traditions' },
        { name: 'An imperial capital: Vijayanagara' },
        { name: 'Peasants, zamindars and the state' },
        { name: 'Colonialism and the countryside' },
        { name: 'Rebels and the Raj' },
        { name: 'Mahatma Gandhi and the national movement' },
        { name: 'Framing the Constitution' },
      ],
      traps: [
        'Treating source-based questions as general knowledge — quote the source given.',
        'Writing a summary of the chapter instead of the specific claim the question makes.',
        'Skipping the "map work" practice; it is a guaranteed few marks.',
      ],
    },
    {
      subject: 'Geography',
      stream: 'humanities',
      assessment: '70 theory + 30 practical',
      units: [
        { name: 'Human geography: nature and scope' },
        { name: 'Population: distribution, density and growth' },
        { name: 'Human development' },
        { name: 'Primary, secondary, tertiary and quaternary activities' },
        { name: 'Transport and communication' },
        { name: 'International trade' },
        { name: 'Human settlements' },
        { name: 'Population, migration and settlement patterns in India' },
        { name: 'Land resources and agriculture' },
        { name: 'Water resources, mineral and energy resources' },
        { name: 'Planning and sustainable development in India' },
        { name: 'Transport, communication and international trade in India' },
        { name: 'Geographical perspective on selected issues (map work)' },
      ],
      traps: [
        'Missing map marking practice — five marks that need no language skills.',
        'Descriptive answers without a case example from the textbook.',
        'Not using the data/table provided in the question.',
      ],
    },
    {
      subject: 'Psychology',
      stream: 'humanities',
      assessment: '70 theory + 30 practical',
      units: [
        { name: 'Variations in psychological attributes' },
        { name: 'Self and personality' },
        { name: 'Meeting life challenges' },
        { name: 'Psychological disorders' },
        { name: 'Therapeutic approaches' },
        { name: 'Attitude and social cognition' },
        { name: 'Social influence and group processes' },
        { name: 'Psychology and life' },
        { name: 'Developing psychological skills' },
      ],
      traps: [
        'Defining a disorder without its criteria, or listing criteria without a definition.',
        'Confusing the psychology schools in the short-answer questions.',
        'No examples — this paper rewards one concrete textbook example per point.',
      ],
    },
    {
      subject: 'English Core',
      stream: 'core',
      assessment: '80 theory + 20 internal',
      units: [
        { name: 'Reading: comprehension of unseen passages', focus: 'note-making, summary' },
        { name: 'Writing: notice, invitation, letters (formal/informal)', focus: 'format scores first' },
        { name: 'Writing: article, report, speech' },
        { name: 'Literature: Flamingo (prose and poetry)' },
        { name: 'Literature: Vistas (supplementary)' },
        { name: 'Long-answer questions on theme, character and value', focus: 'cite the text' },
      ],
      traps: [
        'Writing an answer with no textual evidence — "the poem shows loss" earns nothing.',
        'Ignoring the word limit; exceeding it costs time and gains nothing.',
        'Forgetting the format conventions in writing skills (sender, date, signature).',
      ],
    },
    {
      subject: 'Computer Science',
      stream: 'core',
      assessment: '70 theory + 30 practical',
      units: [
        { name: 'Python revision: data types, lists, dictionaries' },
        { name: 'Functions and parameter passing' },
        { name: 'File handling (text, binary, CSV)' },
        { name: 'Data structures: stack and queue with lists' },
        { name: 'Computer networks: topologies, protocols, devices' },
        { name: 'Database concepts, SQL, and interfaces' },
      ],
      traps: [
        'Writing code without the exact output the question asks for.',
        'Forgetting error handling in file questions.',
        'Mixing SQL syntax across dialects — write the standard form taught in NCERT.',
      ],
    },
    {
      subject: 'Applied Mathematics',
      stream: 'commerce',
      assessment: '70 theory + 30 practical',
      units: [
        { name: 'Numbers, quantification and numerical applications' },
        { name: 'Indices, logarithms, and mathematics of finance' },
        { name: 'Probability distributions' },
        { name: 'Sampling, sampling distribution and inference' },
        { name: 'Variance and standard deviation' },
        { name: 'Data interpretation' },
        { name: 'Time-based data and index numbers' },
        { name: 'Population and education statistics' },
      ],
      traps: [
        'Formula sheets are provided — not using them wastes the marks they are worth.',
        'Financial maths errors from compounding frequency.',
        'Statistic answers with no interpretation line.',
      ],
    },
  ],
  verify: BOARD_VERIFY,
};

/**
 * Entrance exams.
 *
 * Kept shorter than the board curriculum on purpose: JEE and NEET are not
 * chapter lists but a difficulty ladder over Class 11–12 material, and the useful
 * thing a coach knows is the practice loop, not the table of contents.
 */
export const ENTRANCE: Curriculum = {
  id: 'entrance',
  label: 'JEE / NEET',
  exam: 'JEE Main & Advanced or NEET-UG',
  audience: 'a Class 11–12 student preparing for an engineering or medical entrance exam',
  pattern: [
    'JEE Main: three papers — Physics, Chemistry, Mathematics — computer-based, with numerical-value questions in each.',
    'JEE Advanced: two papers on one day, multi-correct and matching questions, far heavier on reasoning depth than Main.',
    'NEET-UG: single paper, Physics + Chemistry + Biology, pen-and-paper, with negative marking on every wrong answer.',
    'All three reward speed on known questions and surrender on unknowns — attempting everything is a losing strategy when negative marking applies.',
  ],
  strategy: [
    'Build a chapter ladder, not a reading list: every chapter has levels (concept → standard problems → previous-year → timed set). Do not leave a level unfinished to start a new chapter.',
    'Keep a problem log with the exact step where you stalled. The pattern in that log is your syllabus, more accurately than any check-list.',
    'Simulate the real paper weekly once the syllabus is 60% done — same duration, same marking scheme, no notes.',
    'Analyse mocks by category: careless, concept gap, time sink. Each needs a different fix and a careless error needs no new studying.',
    'For NEET, biology recall is the highest-yield hour of the day; put it where your attention is best, not at the end.',
    'For JEE Advanced, practise derivation-first: if you cannot re-derive the formula, the formula will fail you on a twisted problem.',
    'Sleep is part of the plan. A tired brain loses more marks per hour than an extra hour of revision gains.',
  ],
  subjects: [],
  verify:
    'Exam patterns and marking schemes change between sessions — confirm the current pattern, ' +
    'the number of attempts and the syllabus reductions with web_search before planning around them.',
};

export const CURRICULA: readonly Curriculum[] = [BOARD12, ENTRANCE];

export function getCurriculum(id: string): Curriculum | undefined {
  return CURRICULA.find(item => item.id === id);
}

/**
 * A compact rendering for the prompt.
 *
 * The whole curriculum would be ~6 KB of prose per turn, most of it irrelevant to
 * the task at hand. This prints the pattern and the strategy in full (they are
 * short and always useful) and only lists the subjects the goal actually
 * mentions, with a count of the rest.
 */
export function curriculumBlock(curriculum: Curriculum, goal: string, maxSubjects = 3): string {
  const haystack = goal.toLowerCase();
  const mentioned = curriculum.subjects.filter(subject => {
    const needle = subject.subject.toLowerCase();
    const first = needle.split(' ')[0];
    return haystack.includes(needle) || haystack.includes(first);
  });
  const shown = (mentioned.length > 0 ? mentioned : curriculum.subjects).slice(0, maxSubjects);

  const subjects = shown.map(subject => {
    const units = subject.units.map(unit => `    · ${unit.name}${unit.focus ? ` — ${unit.focus}` : ''}`).join('\n');
    const traps = subject.traps.map(trap => `    ! ${trap}`).join('\n');
    return [`  ${subject.subject} (${subject.assessment})`, units, traps ? `  Where marks are lost:\n${traps}` : '']
      .filter(Boolean)
      .join('\n');
  });

  const rest = curriculum.subjects.length - shown.length;

  return [
    `## Curriculum: ${curriculum.label} — ${curriculum.exam}`,
    `Written for ${curriculum.audience}.`,
    '',
    'How the paper is built:',
    ...curriculum.pattern.map(line => `  · ${line}`),
    '',
    'How to teach and answer:',
    ...curriculum.strategy.map((line, index) => `  ${index + 1}. ${line}`),
    '',
    subjects.length ? 'The units in play:' : '',
    ...subjects,
    rest > 0 ? `\n  (${rest} more subject${rest === 1 ? '' : 's'} in this curriculum — name one and it will be listed.)` : '',
    '',
    `Check before you commit: ${curriculum.verify}`,
  ]
    .filter(line => line !== '')
    .join('\n');
}
