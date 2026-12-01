const fs = require('fs');
const path = require('path');
const vm = require('vm');

const src = fs.readFileSync(path.join(__dirname, '../../src/frontend/CutterLogic.html'), 'utf8').replace(/^<script>|<\/script>\s*$/g, '');
const ctx = vm.createContext({});
vm.runInContext(src, ctx);
const { CutterLogic } = ctx;

const page = (pageNo, lines) => ({ pageNo, width: 600, height: 800, items: lines.map(([str, x, y]) => ({ str, x, y, h: 12 })) });

describe('Finding questions in a PDF page', () => {
  test('recognises common numbering styles, including Telugu and Hindi digits', () => {
    ['1.', '1)', '(1)', 'Q1.', 'Q.1)', 'Question 1:', '౧.', '१.'].forEach(m => expect(CutterLogic.MARKER.test(m + ' text')).toBe(true));
    ['1.5 metres', 'Page 1 of 4', 'A) option', 'x. text'].forEach(m => expect(CutterLogic.MARKER.test(m)).toBe(false));
    expect(CutterLogic.toNumber('౧౨')).toBe(12);
    expect(CutterLogic.toNumber('१२')).toBe(12);
  });

  test('one box per question, from its number to the next question', () => {
    const boxes = CutterLogic.detect([page(1, [
      ['Instructions: answer all questions', 40, 40],
      ['1.', 40, 100], ['What is light?', 70, 100], ['(A) wave (B) particle', 70, 130],
      ['2.', 40, 250], ['Speed of sound?', 70, 250],
      ['3.', 40, 500], ['Unit of force?', 70, 500]
    ])]);
    expect(boxes.map(b => [b.number, b.y, b.h])).toEqual([[1, 94, 150], [2, 244, 250], [3, 494, 282]]);
  });

  test('option labels and numbered lines inside a question do not start a new question', () => {
    const boxes = CutterLogic.detect([page(1, [
      ['5.', 40, 100], ['Arrange in order:', 70, 100], ['(1) red', 80, 130], ['(2) green', 80, 160],
      ['6.', 40, 300], ['Next question', 70, 300]
    ])]);
    expect(boxes.map(b => b.number)).toEqual([5, 6]);
  });

  test('numbers far to the right (marks, page numbers) are ignored', () => {
    const boxes = CutterLogic.detect([page(1, [['1.', 40, 100], ['Question', 70, 100], ['2.', 500, 120], ['2.', 40, 400]])]);
    expect(boxes.map(b => b.number)).toEqual([1, 2]);
  });

  test('a question running onto the next page gets a continuation box', () => {
    const boxes = CutterLogic.detect([page(1, [['1.', 40, 100], ['2.', 40, 600]]), page(2, [['continued text', 70, 40], ['3.', 40, 300]])]);
    expect(boxes.map(b => [b.number, b.page, !!b.continuation])).toEqual([[1, 1, false], [2, 1, false], [2, 2, true], [3, 2, false]]);
  });

  test('boxes without numbers are numbered in reading order', () => {
    const out = CutterLogic.renumber([{ page: 2, y: 10 }, { page: 1, y: 300, number: 4 }, { page: 1, y: 600 }]);
    expect(out.map(b => b.number)).toEqual([4, 5, 6]);
  });
});
