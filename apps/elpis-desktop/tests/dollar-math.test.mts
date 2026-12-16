// lib/dollar-math.ts: remark-math reads only dollars, so a reply's \( … \) and \[ … \] become dollars, a line that is only
// $$ … $$ becomes a display block, and code keeps its source.
import test from 'node:test';
import assert from 'node:assert/strict';
import { dollarMath } from '../lib/dollar-math.ts';

test('bracket math becomes dollar math and a $$ line becomes a display block', () => {
  assert.equal(dollarMath('with brackets \\(\\frac{1}{2}\\).'), 'with brackets $\\frac{1}{2}$.');
  assert.equal(dollarMath('\\[ x^2 \\]'), '\n$$\nx^2\n$$\n');
  assert.equal(dollarMath('$$\\sum_{k=0}^{n} k$$'), '$$\n\\sum_{k=0}^{n} k\n$$');
  assert.equal(dollarMath('Plain $a^2$ stays.'), 'Plain $a^2$ stays.', 'single dollars are already what remark-math reads');
});

test('display math stays inside its Markdown quote and retains real comparisons', () => {
  const display = '> $$\n> 4a^3 + 2b^3 = c^3.\n> $$';
  assert.equal(dollarMath(display), display);
  assert.equal(dollarMath('> \\[\n> 4a^3 + 2b^3 = c^3.\n> \\]'), display);
  assert.equal(dollarMath('> $$4a^3 + 2b^3 = c^3.$$'), display);
  assert.equal(dollarMath('> > \\[ x > 2 \\]'), '> > $$\n> > x > 2\n> > $$');
  assert.equal(dollarMath('> \\(x^3 > y\\)'), '> $x^3 > y$');
  assert.equal(dollarMath('> \\[\n> x > 2'), '> \\[\n> x > 2');
});

test('inline code and fenced code keep their source', () => {
  assert.equal(dollarMath('Code stays code: `\\(x\\)` and `$y$`, but \\(z\\) is math.'), 'Code stays code: `\\(x\\)` and `$y$`, but $z$ is math.');
  const fenced = '```\n\\[ not math \\]\n$$ also not $$\n```';
  assert.equal(dollarMath(fenced), fenced);
});

// 11 Nov, Masih's screenshot: "reported about $0.34 **. A fixed ten-question set … should be around **$0.70 before
// retries" showed as one italic formula with the words run together. A dollar of an amount is not a formula.
test('an amount of money is not a formula; a real formula beside one still is', () => {
  const said = 'reported about $0.34 **. A fixed set, should be around **$0.70 before retries. Replacing the $10 proposal.';
  assert.equal(dollarMath(said), said.replaceAll('$', '\\$'));
  assert.equal(dollarMath('It costs $5 and $6.'), 'It costs \\$5 and \\$6.');
  assert.equal(dollarMath('From $5-$10 a month.'), 'From \\$5-\\$10 a month.');
  assert.equal(dollarMath('Here $x^2$ costs $5.'), 'Here $x^2$ costs \\$5.');
  assert.equal(dollarMath('So \\(5\\) and $2n$ are numbers.'), 'So $5$ and $2n$ are numbers.', 'a formula may start with a digit');
  assert.equal(dollarMath('Then $3 + 4 = 7$ holds.'), 'Then $3 + 4 = 7$ holds.', 'a sum is a formula');
  const withFormula = 'about $0.34 **. A set, around **$0.70 before retries. The $10 proposal. Still math: $x^2$.';
  assert.equal(dollarMath(withFormula), withFormula.replace('$0.34', '\\$0.34').replace('$0.70', '\\$0.70').replace('$10', '\\$10'));
  assert.equal(dollarMath('It was $1,000,000, or $5/month, or $5k a year.'), 'It was \\$1,000,000, or \\$5/month, or \\$5k a year.');
  assert.equal(dollarMath('Already escaped \\$5 stays, and `$5 in code` stays.'), 'Already escaped \\$5 stays, and `$5 in code` stays.');
  assert.equal(dollarMath('$$\\sum_{k=0}^{n} k$$'), '$$\n\\sum_{k=0}^{n} k\n$$', 'display formulas are untouched');
});

test('explicit inline math bypasses currency guesses, including when a stream closes the delimiter', () => {
  const start = '🧮 $5 each. مقدار \\(1/x';
  assert.equal(dollarMath(start), '🧮 \\$5 each. مقدار \\(1/x');
  assert.equal(dollarMath(start + '\\) and \\(2 x + 1\\).'), '🧮 \\$5 each. مقدار $1/x$ and $2 x + 1$.');
  assert.equal(dollarMath('Cost $5/month. Compare $1/x$.'), 'Cost \\$5/month. Compare $1/x$.');
  for (const prefix of ['', '🧮 ', '👩‍💻 ', 'مقدار ']) {
    assert.equal(dollarMath(prefix + '$5 and $a^2$ then $6.'), prefix + '\\$5 and $a^2$ then \\$6.');
  }
});

test('code spans and open or closed tilde fences keep literal prices and delimiters', () => {
  const code = '``a ` \\(x\\) $5 ` b``';
  const fence = '~~~tex\n\\[ x^2 \\]\n$5 and $6';
  assert.equal(dollarMath(code + ' \\(y\\)'), code + ' $y$');
  assert.equal(dollarMath(fence), fence);
  assert.equal(dollarMath(fence + '\n~~~\n\\(z\\)'), fence + '\n~~~\n$z$');
});
