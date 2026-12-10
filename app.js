'use strict';

// Local preview only: all interaction state lives in this page's memory.
// No network calls, browser storage, analytics, or persistent user content.
const rounds = [
  {
    question: 'What would make an ordinary day feel special?',
    hint: 'Take turns choosing. No score, no pressure.',
    answers: [['☀', 'A slow breakfast together'], ['✿', 'A surprise little adventure'], ['☾', 'A quiet evening, phones away']]
  },
  {
    question: 'Pick a tiny adventure for your next free afternoon.',
    hint: 'There are no wrong answers. Just see where the conversation goes.',
    answers: [['↟', 'Find a new place nearby'], ['⌂', 'Make something at home'], ['☼', 'Go wherever the day takes us']]
  },
  {
    question: 'What is a small thing you hope we do more often?',
    hint: 'You can skip anything that does not feel right.',
    answers: [['♡', 'Say the nice thing out loud'], ['♫', 'Laugh until we forget why'], ['☕', 'Make time with no plan']]
  }
];
let roundIndex = -1;
const card = document.querySelector('#game-card');
const question = document.querySelector('#question');
const hint = document.querySelector('#hint');
const answerList = document.querySelector('#answers');
const dots = [...document.querySelectorAll('.step-dot')];

function renderRound(index) {
  roundIndex = index % rounds.length;
  const round = rounds[roundIndex];
  card.style.opacity = '0';
  card.style.transform = 'translateY(5px)';
  window.setTimeout(() => {
    question.textContent = round.question;
    hint.textContent = round.hint;
    answerList.replaceChildren(...round.answers.map(([symbol, label]) => {
      const button = document.createElement('button');
      button.className = 'answer';
      button.type = 'button';
      button.dataset.answer = label;
      const icon = document.createElement('span');
      icon.className = 'answer-icon';
      icon.textContent = symbol;
      const text = document.createElement('span');
      text.textContent = label;
      const arrow = document.createElement('span');
      arrow.className = 'arrow';
      arrow.textContent = '↗';
      button.append(icon, text, arrow);
      return button;
    }));
    dots.forEach((dot, i) => dot.classList.toggle('active', i === roundIndex));
    card.style.opacity = '1';
    card.style.transform = 'translateY(0)';
  }, 140);
}

document.querySelector('#start-game').addEventListener('click', () => {
  renderRound((roundIndex + 1) % rounds.length);
  document.querySelector('#game-card').scrollIntoView({ behavior: 'smooth', block: 'center' });
});
answerList.addEventListener('click', (event) => {
  const button = event.target.closest('.answer');
  if (!button) return;
  answerList.querySelectorAll('.answer').forEach(item => item.classList.toggle('chosen', item === button));
  hint.textContent = 'Chosen for this moment only. Ask each other why.';
});
const dialog = document.querySelector('#privacy-dialog');
document.querySelector('#privacy-open').addEventListener('click', () => dialog.showModal());
document.querySelector('#privacy-close').addEventListener('click', () => dialog.close());
document.querySelector('#privacy-done').addEventListener('click', () => dialog.close());
