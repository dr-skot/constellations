// ═══════════════════════════════════════════════════════════
// THE RUN  (issue #92)
// ═══════════════════════════════════════════════════════════
// Which run the learner is in, as ONE value on the session. A run is a lesson or a level
// check, or there is no run in flight.
//
// This replaced two fields that were the same fact split in half — `session.calibration`
// (a boolean, 9 sites, one of them reached by destructuring in quizScoreReadout, where no
// grep for `session.calibration` finds it) and `session.lessonIdx` (6 sites, only ever 0
// or null, read twice and both times as `== null` — a boolean wearing an index's name).
// Every writer had to set both consistently: calBegin wrote `calibration = true` AND
// `lessonIdx = null`, startLesson wrote `lessonIdx = 0` AND `calibration = false`, and
// nothing enforced the pairing. Setting one and forgetting the other made a session that
// was a lesson and a level check at once, which fails silently and expensively — a level
// check that records exposures writes over the learner's record before D* has measured
// them; a lesson that will not persist loses itself on the next reload.
//
// One field makes that unrepresentable rather than merely unwritten. Plain assignment,
// no setter: unlike askQuestion, which is a transition with a rule, a run has no rule
// beyond being one value at a time, and a setter that only assigns is noise.
//
// (There was a third spelling, `explore.quiz.lessonMode`, distinguishing a lesson's find
// question from the explorer's practice quiz. The practice quiz had been unreachable
// since March 2026, so it and the flag were deleted rather than carried.)
const RUN_NONE        = 'none';
const RUN_LESSON      = 'lesson';
const RUN_LEVEL_CHECK = 'level-check';

function runKind(session) { return session?.run || RUN_NONE; }
function isLesson(session) { return runKind(session) === RUN_LESSON; }
function isLevelCheck(session) { return runKind(session) === RUN_LEVEL_CHECK; }

// ═══════════════════════════════════════════════════════════
// QUIZ STATE
// ═══════════════════════════════════════════════════════════
let settings = { mode: 'diagram', diff: '1', hem: 'B' };
let session = {
  questions: [], idx: 0, correct: 0,
  history: [], choices: [],
  run: RUN_NONE, lessonLabel: '', lastMastered: false,
  calResults: []   // the level check's probe results (see js/calibration-ui.js)
};

// ═══════════════════════════════════════════════════════════
// QUESTION STATE  (issue #77)
// ═══════════════════════════════════════════════════════════
// A question has three states and the code used to model two, across three flags that
// already disagreed: session.answered (identify path only, and stale while a find
// question is up, because it is assigned below the find early-return), history[idx]
// (which cannot tell "never shown" from "shown, not answered"), and
// explore.quiz.answered (find path only).
//
//   unasked ──ask──▶ asked ──answer──▶ answered
//
// `asked` is the state that was missing, and recordSeen is the side effect that belongs
// on the transition into it: it records that the question was PUT TO the learner. With
// no transition to hang it on it was a guard on a state — "no answer yet" — which is
// true on EVERY re-render of an unanswered question, so a reload mid-question or a step
// back with Previous recorded the exposure again. That inflated `seen` without touching
// `correct`, which cools a constellation early in the review queue.
//
// askQuestion returns whether it actually transitioned, and that return value is what
// the caller gates recordSeen on. A second ask is not a transition, so it cannot record.
const QUESTION_UNASKED  = 'unasked';
const QUESTION_ASKED    = 'asked';
const QUESTION_ANSWERED = 'answered';

function questionState(q) { return q?.state || QUESTION_UNASKED; }
function questionIsAnswered(q) { return questionState(q) === QUESTION_ANSWERED; }

// unasked → asked. Returns true only for the transition itself; an already-asked or
// already-answered question stays where it is and answers false.
// Compares the state rather than testing q.state for truthiness: a question restored
// from storage carries the string 'unasked' where a freshly-planned one carries nothing,
// and both mean the same thing. Truthiness got this wrong and silently stopped every
// resumed lesson from recording exposures at all.
function askQuestion(q) {
  if (!q || questionState(q) !== QUESTION_UNASKED) return false;
  q.state = QUESTION_ASKED;
  return true;
}

// → answered, from wherever. A find question can be answered without a separate ask
// (its ask and its first render are the same moment), so this does not require `asked`.
function answerQuestion(q) { if (q) q.state = QUESTION_ANSWERED; }

// The two session-level halves, so no caller has to reach through to the current
// question itself — the reading side is what replaced session.answered: one value, asked
// of the question, with no second copy to go stale.
function sessionAnswered(session) {
  return questionIsAnswered(session.questions[session.idx]);
}
function answerCurrentQuestion(session) {
  answerQuestion(session.questions[session.idx]);
}
function currentCon() {
  const q = session.questions[session.idx];
  return q ? q.con : null;
}

// What the header's score slot says. A lesson counts; a level check does not (#67).
//
// A level check works by climbing PAST the point where the learner stops being right —
// computeDStar looks for the band where misses start outnumbering hits — so wrong later
// probes are the measurement working, not failure. Reporting "0 correct" through that
// contradicts the offer screen one step earlier, which promised placement in about 90
// seconds, and invites the one expensive error path here: quitting partway, which scores
// D* = 0 and drops the learner into the introduction grind the feature exists to spare
// them.
//
// A parameter rather than a fork, in the same spirit as #64: both flows ask this, so the
// wording cannot later change for only one of them. The x / 8 counter and the progress
// bar are untouched — position is honest, score is not.
function quizScoreReadout({ correct, run }) {
  return run === RUN_LEVEL_CHECK ? 'Finding your level…' : `${correct} correct`;
}

// ── The identify screen's panel ──────────────────────────────────────────────
// One panel, mounted on first use into the two hosts that screen provides: the
// picture above, the toggles sharing the question label's slot below. The viewer
// mounts its own (issue #73), which is the whole reason this is a component.
let _identifyPanel = null;
function identifyPanel() {
  if (!_identifyPanel) {
    _identifyPanel = createRevealPanel({
      picture: document.getElementById('identify-picture'),
      controls: document.getElementById('identify-label-area'),
      layers: revState,
      onLayerChange(value, on) {
        revState[value] = on;
        saveLessonSession();
        // Only a reveal already on screen redraws — the panel knows whether there is
        // one, which is what the lesson session used to be asked.
        if (!_identifyPanel.shownIntent()) return;
        // Redraw NOW, whatever the photograph is doing. Waiting for a late photo is the
        // panel's job and it already does it, with a guard this could not express: its
        // handler repaints only if the constellation is still the one showing. This used
        // to assign over that handler slot — onload is one last-writer-wins slot, not a
        // subscription — replacing the guarded version with an unguarded one (#93).
        // Redrawing immediately is also what makes the toggle feel alive: it used to
        // defer the WHOLE repaint until the image landed, so turning the photo layer
        // *off* mid-download did nothing at all.
        //
        // Redrawing now is not merely nicer, it is REQUIRED: the panel's handler repaints
        // with `shown.intent`, which only a redraw updates. Defer this call and the photo
        // lands against the pre-toggle intent and never appears at all.
        //
        // Known trade-off, accepted deliberately: turning the photo ON before it has
        // downloaded now repaints to the "photo on, not loaded" reveal — which shows
        // neither photograph nor stars (js/reveal.js documents that as pre-extraction
        // behaviour, kept on purpose). With Diagram also off that is a bare gradient for
        // the rest of the download, where the old code left the previous frame up. It
        // self-corrects when the image lands. Making it show stars instead would change
        // what a reveal looks like, which is a design decision and not this ticket's.
        _identifyPanel.redraw(identifyRevealIntent());
      },
    });
  }
  return _identifyPanel;
}

// The reveal the IDENTIFY SCREEN is asking for: its own toggles, the question's mode,
// rotation, and the learner's chosen star-figure set. The painter adds what only it
// knows — whether the photograph and artwork have loaded — and resolves the two into
// draw flags (js/reveal.js). The constellation viewer will build its own intent from
// its own state rather than borrowing this one (issue #73).
function identifyRevealIntent() {
  return {
    layers: {
      photo: revState.photo, diagram: revState.diagram,
      art: revState.art, boundary: revState.boundary,
    },
    mode: settings.mode,
    rotation: session.rotation,
    source: diagramSource,
  };
}

// Redraw the identify screen's canvas in place (e.g. after switching the diagram
// source) without the full showLessonQuestion side effects.
function redrawIdentifyFigure() {
  const q = session.questions[session.idx];
  if (!q) return;
  const con = q.con;
  if (sessionAnswered(session)) { identifyPanel().redraw(identifyRevealIntent(), con); return; }
  identifyPanel().showFigure(con, { mode: settings.mode, rotation: session.rotation });
}

// Thin adapters over the pure round-trip in js/lesson-session.js. This layer owns
// sessionStorage, the "only persist an active lesson" policy, and the DOM/toggle-
// group application; sessionToJSON/sessionFromJSON own the payload shape.
function saveLessonSession() {
  if (!isLesson(session)) return;
  sessionStorage.setItem('lesson-session', JSON.stringify(sessionToJSON(
    session,
    typeof revState !== 'undefined' ? revState : undefined,
    typeof eqRevState !== 'undefined' ? eqRevState : undefined
  )));
}

// The one place that forgets a lesson (#91). Three callers reach it for three different
// reasons — endLesson (finished), "Reset all progress" (erased), and the level check
// handing off to a fresh lesson on a seeded exposure (superseded) — and each used to spell
// it as its own `sessionStorage.removeItem` against a string literal, so the layer that
// claims to own this key did not own it: five sites named the string, two were the owner.
//
// The three genuinely want the same operation, which was worth checking rather than
// assuming: none carries a condition of its own, and all three are load-bearing rather
// than defensive — the result screen's next-lesson button routes through
// navigate('lesson'), so without endLesson's clear it would resume the lesson that just
// finished. What the name buys is a home for the policy the removals don't have yet:
// saveLessonSession already refuses a level check, and the clears refused nothing.
//
// STORAGE ONLY, deliberately. It does not touch session.run or session.questions — a
// cleared session means "nothing to resume after a reload", not "no lesson in progress".
// endLesson clears the key and then renders the result screen off the spent lesson still
// in memory, so widening this would break it.
function clearLessonSession() {
  sessionStorage.removeItem('lesson-session');
}

function tryResumeLesson() {
  try {
    const restored = sessionFromJSON(JSON.parse(sessionStorage.getItem('lesson-session')), C);
    if (!restored) return false;
    session.questions = restored.questions;
    session.idx = restored.idx;
    session.correct = restored.correct;
    session.history = restored.history;
    // The payload carries no run of its own — resuming is what makes this a lesson, and
    // only a lesson is ever persisted (saveLessonSession refuses anything else). That is
    // why LESSON_SESSION_V did not have to move for #92.
    session.run = RUN_LESSON;
    session.lessonLabel = restored.lessonLabel;
    // No session.answered to reset — each question carries its own state, restored from
    // the payload (#77). Resetting it here is exactly how a reload used to land on an
    // already-asked question looking untouched, and record its exposure a second time.
    // Restore reveal toggle states (globals + toggle-group DOM)
    if (restored.revState) {
      for (const k of Object.keys(restored.revState)) {
        revState[k] = restored.revState[k];
        identifyPanel().setLayer(k, restored.revState[k]);
      }
    }
    if (restored.eqRevState) {
      for (const k of Object.keys(restored.eqRevState)) {
        eqRevState[k] = restored.eqRevState[k];
        if (_eqRevToggleGroup) _eqRevToggleGroup.setValue(k, restored.eqRevState[k]);
      }
    }
    document.getElementById('identify-breadcrumb-stage').textContent = restored.lessonLabel;
    document.getElementById('identify-breadcrumb').style.display = '';
    showLessonQuestion();
    return true;
  } catch { return false; }
}

function getDistractors(correct, pool) {
  const others = pool.filter(c => c !== correct).sort(() => Math.random() - .5);
  const same = others.filter(c => c.diff === correct.diff);
  const rest = others.filter(c => c.diff !== correct.diff);
  return [...same, ...rest].slice(0, 3);
}

function updatePrevBtn() {
  // Calibration has no "previous" (going back would let a probe be re-answered and
  // re-scored); the quiz keeps its normal Previous affordance.
  if (isLevelCheck(session)) { document.getElementById('btn-prev').classList.remove('show'); return; }
  document.getElementById('btn-prev').classList.toggle('show', session.idx > 0);
}

function showLessonQuestion() {
  const q = session.questions[session.idx];
  if (!q) return;
  const hist = session.history[session.idx];
  console.log('[quiz] question', session.idx, q.con.name, q.type, q.mode, 'answerMode:', q.answerMode, 'noBounds:', q.noBounds, 'distLevel:', q.distanceLevel);

  const total = session.questions.length;
  document.getElementById('hud-progress').textContent = `${session.idx + 1} / ${total}`;
  document.getElementById('hud-score').textContent = quizScoreReadout(session);
  document.getElementById('prog-fill').style.width = `${(session.idx / total) * 100}%`;

  // The one call site, deliberately above the fork so the two kinds of question cannot
  // drift apart again: the find branch used to record unconditionally while the identify
  // branch guarded, so re-rendering an ANSWERED find question — exactly what returning
  // from a finding guide does — counted the exposure twice (#75, #76).
  //
  // And it is a TRANSITION now, not a guard on a state (#77). askQuestion answers true
  // only for unasked → asked, so re-showing a question the learner has already been
  // shown — a reload mid-question, a step back with Previous — records nothing. The old
  // guard asked "no answer yet", which is true every one of those times.
  //
  // The level check measures before it seeds (D*), so a probe records nothing: a lucky
  // right answer must not credit the constellation. It still transitions, because the
  // state describes the question, not the bookkeeping.
  const firstAsk = askQuestion(q);
  if (firstAsk && !isLevelCheck(session)) recordSeen(q.con.abbr, questionKey(q));
  // Persist the transition itself. Both branches below happen to save when they set
  // their own first-ask field (q.rotation, q.startP) — which is exactly the accidental
  // encoding #77 removes, so the state must not depend on it still being true.
  if (firstAsk) saveLessonSession();

  if (q.type === 'find') { startLessonFindQuestion(q); return; }

  showScreen('identify');
  settings.mode = q.mode;

  const con = q.con;
  // The data still says 'autocomplete' (saved sessions and goldens carry it); what the
  // learner sees is the letter picker.
  const isLetters = q.answerMode === 'autocomplete';

  document.getElementById('feedback').textContent = '';
  identifyPanel().clear();
  // Reset reveal toggles to all-on only for unanswered questions
  if (!hist) {
    for (const k of ['photo', 'diagram', 'art', 'boundary']) {
      revState[k] = true;
      identifyPanel().setLayer(k, true);
    }
  }
  document.getElementById('btn-next').classList.remove('show');

  const panel = identifyPanel();
  panel.photoBox.classList.remove('show');
  panel.photoImg.classList.remove('show');
  panel.canvas.style.display = 'block';
  panel.circular(true);

  if (hist) {
    session.rotation = hist.rotation;
  } else {
    if (q.rotation == null) {
      q.rotation = Math.random() * Math.PI * 2;
      saveLessonSession();
    }
    session.rotation = q.rotation;
  }

  panel.resize();   // only when it changed — see sizeCanvas (projection.js)

  // The question is drawn first; a reveal may follow. showFigure also clears the
  // panel's record of what it is showing, so a late image cannot paint a reveal over
  // a question the learner has not answered.
  panel.showFigure(con, { mode: settings.mode, rotation: session.rotation });

  const grid = document.getElementById('ans-grid');
  grid.className = isLetters ? 'ans-grid letters' : 'ans-grid';
  document.querySelector('#identify-label-area .q-label').textContent = Q_LABEL;

  // Distractor pool: diff 1–2 (13 well-known constellations) are always included;
  // others must have been introduced already or appear in this lesson.
  const exp = loadExposure();
  const lessonAbbrs = new Set(session.questions.map(q => q.con.abbr));
  const distractorPool = C.filter(c =>
    c.stars.length > 0 &&
    (c.diff <= 2 || lessonAbbrs.has(c.abbr) || (exp[c.abbr]?.['identify/diagram']?.seen || 0) > 0)
  );

  if (hist) {
    grid.innerHTML = '';
    hist.choices.forEach(c => {
      const btn = document.createElement('button');
      btn.className = 'ans-btn';
      btn.textContent = c.name;
      btn.disabled = true;
      if (c === con) btn.classList.add('ok');
      else if (c === hist.chosen && hist.chosen !== con) btn.classList.add('err');
      grid.appendChild(btn);
    });
    // Re-rendering an answered question has to make the same depth decision the live
    // answer made below, including the level check's "no way out" (#64). It is above
    // the level-check fork rather than below it, so the run is asked here too —
    // otherwise a re-shown probe would sprout the link the live one refuses. Not
    // reachable today (a probe's caption has no anchor, so nothing can start a detour
    // back to one), which is exactly the kind of fork the #64 Background warned about.
    const revealLink = isLevelCheck(session) ? false : 'blurb';
    document.getElementById('feedback').innerHTML = hist.wasCorrect
      ? `✓ Correct! — ${conLabel(con, { link: revealLink })}`
      : `✗ That was ${conLabel(con, { link: revealLink })}`;
    identifyPanel().showReveal(con, identifyRevealIntent());
    document.getElementById('btn-next').classList.add('show');
  } else if (isLetters) {
    letterPrefix = '';
    renderLetterPicker();
  } else {
    grid.innerHTML = '';
    if (!q.choices) {
      const wrongs = getDistractors(con, distractorPool);
      q.choices = [con, ...wrongs].sort(() => Math.random() - .5).map(c => c.abbr);
      saveLessonSession();
    }
    session.choices = q.choices.map(abbr => C.find(c => c.abbr === abbr)).filter(Boolean);
    session.choices.forEach(c => {
      const btn = document.createElement('button');
      btn.className = 'ans-btn';
      btn.textContent = c.name;
      btn.addEventListener('click', () => handleAnswer(c, con));
      grid.appendChild(btn);
    });
  }

  updatePrevBtn();
}

function handleAnswer(chosen, correct) {
  // The double-answer guard asks the question, not a session-level flag (#77).
  if (sessionAnswered(session)) return;
  answerCurrentQuestion(session);

  session.history[session.idx] = {
    chosen, wasCorrect: chosen === correct,
    rotation: session.rotation, choices: session.choices,
  };

  document.querySelectorAll('.ans-btn').forEach(b => {
    b.disabled = true;
    if (b.textContent === correct.name) b.classList.add('ok');
    else if (b.textContent === chosen.name && chosen !== correct) b.classList.add('err');
  });

  // Level check: record the probe result (by diff band) for D* scoring — no exposure
  // write, no reveal. Everything else (screen, choices, feedback) is the quiz's own, so
  // the probe looks identical to an identify question.
  if (isLevelCheck(session)) {
    const right = chosen === correct;
    session.calResults[session.idx] = { diff: correct.diff, correct: right };
    // session.correct still counts — the payoff panel reports it once at the end. It is
    // the RUNNING readout that misleads, so the header keeps saying what it is doing.
    if (right) {
      session.correct++;
      document.getElementById('hud-score').textContent = quizScoreReadout(session);
    }
    // A level check offers no way out of itself: no link, no blurb, no guide, no
    // explorer (#64). It is a test of what you already know, not a place to learn.
    document.getElementById('feedback').innerHTML = right
      ? `✓ Correct! — ${conLabel(correct, { link: false })}`
      : `✗ That was ${conLabel(correct, { link: false })}`;
    document.getElementById('btn-next').classList.add('show');
    updatePrevBtn();
    return;
  }

  if (chosen === correct) {
    session.correct++;
    document.getElementById('hud-score').textContent = quizScoreReadout(session);
    document.getElementById('feedback').innerHTML = `✓ Correct! — ${conLabel(correct, { link: 'blurb' })}`;
    const q = session.questions[session.idx];
    if (q) recordCorrect(q.con.abbr, questionKey(q));
  } else {
    document.getElementById('feedback').innerHTML = `✗ That was ${conLabel(correct, { link: 'blurb' })}`;
    const q = session.questions[session.idx];
    if (q) recordMiss(q.con.abbr, questionKey(q), chosen.abbr);
  }

  identifyPanel().showReveal(correct, identifyRevealIntent());

  document.getElementById('btn-next').classList.add('show');
  updatePrevBtn();
  saveLessonSession();
}

// ── The letter picker (a letters question's answer area) ─────────────────────
// The stepping rules are pure (js/letter-picker.js); this is their DOM. The prefix lives
// here, reset per question, and is never persisted: a reload or a step back starts over.
const Q_LABEL = 'What constellation is this?';
let letterPrefix = '';
let _letterNames = null;
function letterNames() {
  return _letterNames ||= C.map(c => c.name).sort((a, b) => a.localeCompare(b));
}

function isLettersQuestionOpen() {
  const q = session.questions[session.idx];
  return !!q && q.type !== 'find' && q.answerMode === 'autocomplete' && !sessionAnswered(session);
}

function setLetterPrefix(prefix) {
  if (!isLettersQuestionOpen()) return;
  letterPrefix = prefix;
  renderLetterPicker();
}

// Answering goes through handleAnswer like a choice question. The two names become the
// question's choices, so an answered letters question re-renders the way a choice one does.
function answerByLetters(name) {
  const q = session.questions[session.idx];
  const chosen = C.find(c => c.name === name);
  if (!q || !chosen) return;
  session.choices = chosen === q.con ? [chosen] : [chosen, q.con];
  handleAnswer(chosen, q.con);
}

function renderLetterPicker() {
  const grid = document.getElementById('ans-grid');
  const label = document.querySelector('#identify-label-area .q-label');
  const step = letterPickerStep(letterNames(), letterPrefix);

  label.innerHTML = '';
  if (!letterPrefix) label.textContent = Q_LABEL;
  else {
    const shown = document.createElement('span');
    shown.className = 'lp-prefix';
    shown.textContent = letterPrefix + '…';
    const back = document.createElement('button');
    back.className = 'lp-back';
    back.textContent = '⌫ Back';
    back.addEventListener('click', () => setLetterPrefix(letterPrefix.slice(0, -1)));
    label.append(shown, back);
  }

  grid.className = `ans-grid letters ${step.names ? 'names' : 'keys'}`;
  grid.innerHTML = '';
  for (const text of step.names || step.keys) {
    const btn = document.createElement('button');
    btn.textContent = text;
    if (step.names) {
      btn.className = 'ans-btn';
      btn.addEventListener('click', () => answerByLetters(text));
    } else {
      btn.className = 'lp-key';
      btn.addEventListener('click', () => setLetterPrefix(text));
    }
    grid.appendChild(btn);
  }
}

// A physical keyboard on an open letters question. Returns whether the key was used.
// Number keys are not handled here: they pick a visible .ans-btn like in choice mode.
function handleLetterPickerKey(e) {
  if (!isLettersQuestionOpen() || e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.key === 'Backspace') {
    if (letterPrefix) setLetterPrefix(letterPrefix.slice(0, -1));
    return true;
  }
  if (e.key === 'Enter') {
    const step = letterPickerStep(letterNames(), letterPrefix);
    if (step.names?.length === 1) answerByLetters(step.names[0]);
    return true;
  }
  if (e.key.length === 1 && /^[\p{L} ]$/u.test(e.key)) {
    const next = extendLetterPrefix(letterNames(), letterPrefix, e.key);
    if (next) setLetterPrefix(next);
    return true;
  }
  return false;
}

function nextLessonQuestion() {
  if (isLevelCheck(session)) {
    session.idx++;
    if (session.idx >= session.questions.length) finishCalibrationProbes();
    else showLessonQuestion();
    return;
  }
  session.idx++;
  saveLessonSession();
  if (session.idx >= session.questions.length) endLesson();
  else showLessonQuestion();
}

// showScreen moved to js/screens.js, which is now the only writer of the active
// screen — that is what makes currentScreen() trustworthy. The DOM body of it is
// the setScreen sink main.js injects at boot.
