// Run with: npm test
// WhatsApp can't render LaTeX, so answers are turned into plain text first.
import test from "node:test";
import assert from "node:assert/strict";
import { plainForWhatsApp } from "../api/whatsapp.js";

const is = (input, expected) => assert.equal(plainForWhatsApp(input), expected);

test("plain text: fractions keep their meaning", () => {
  is("$$\\frac{9}{8}$$", "9/8");
  is("$x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$", "x = (-b ± √(b² - 4ac))/(2a)");
  is("$y=-\\frac{1}{2}x+\\frac{15}{2}$", "y=-(1/2)x+15/2");
  is("$F=\\frac{kQ_1Q_2}{r^2}$", "F=kQ₁Q₂/r²");
  is("$2\\frac{1}{2}$", "2 1/2");
  is("$\\frac{\\cos^2 x}{\\sin x}$", "(cos² x)/(sin x)");
  is("$\\frac{\\frac{1}{2}}{3}$", "(1/2)/3");
});

test("plain text: powers, indices, roots and units", () => {
  is("$3^{2x}-10(3^x)+9=0$", "3^(2x)-10(3^x)+9=0");
  is("$(1.01)^{-240}$", "(1.01)⁻²⁴⁰");
  is("$2.30\\times10^{-19}\\ \\text{J}$", "2.30 × 10⁻¹⁹ J");
  is("$9.90\\ \\text{m·s}^{-1}$", "9.90 m·s⁻¹");
  is("$28\\,260$ litres", "28 260 litres");
  is("$\\text{R}500\\,000$", "R500 000");
  is("$\\sqrt{5.6}\\approx2.37$", "√5.6 ≈ 2.37");
  is("$\\sqrt{2}x$", "√(2)x");
  is("$\\theta=90^\\circ,\\ 210^{\\circ}$", "θ=90°, 210°");
  is("$H_3O^+$ and $Ca^{2+}$", "H₃O⁺ and Ca²⁺");
  is("$v_f = v_i + a\\Delta t$", "v_f = v_i + aΔt");
  is("$F_{net}\\Delta t=\\Delta p$", "F_net Δt=Δp");
  is("$k=\\pm 6$", "k=±6");
  is("$\\frac{1}{R_p}$", "1/R_p");
  is("$E_{k(\\max)}$", "E_k(max)");
});

test("plain text: functions, limits and sums", () => {
  is("$2\\sin x\\cos x$", "2 sin x cos x");
  is("$2\\sin^2\\theta$", "2 sin² θ");
  is("$\\sin(180^\\circ+x)=-\\sin x$", "sin(180°+x)=-sin x");
  is("$f'(x)=\\lim_{h\\to0}\\frac{f(x+h)-f(x)}{h}$", "f'(x)=lim(h → 0) (f(x+h)-f(x))/h");
  is("$\\bar{x}=\\frac{\\sum x}{n}$", "x\u0304=(Σ x)/n");
  is("$\\left(0,\\frac{9}{8}\\right)$", "(0,9/8)");
  is("$$\\begin{aligned} x&=1 \\\\ y&=2 \\end{aligned}$$", "x =1\ny =2");
});

test("plain text: all the maths delimiters, and formulas that got cut off", () => {
  is("\\(x^2\\) and \\[\\frac{1}{2}\\]", "x² and 1/2");
  is("$$\nx=2\n$$", "x=2");
  is("Step 1\n\n$$x=\\frac{12}{4", "Step 1\n\nx=12/4");
  is("So 3 \\times 4 = 12", "So 3 × 4 = 12");
});

test("plain text: markers and markdown", () => {
  is("[correct] Well done! ✅", "Well done! ✅");
  is("Answer: **$1 : 10$**", "Answer: *1 : 10*");
  is("*Local maximum:* $(-1,\\ 10)$", "*Local maximum:* (-1, 10)");
  is("## Step 1\nDo **this**", "*Step 1*\nDo *this*");
});

test("plain text: ordinary messages and money are left alone", () => {
  for (const s of [
    "It costs $50 and then $60.",
    "The rate is R18.50 to $1, so $50 is R925.",
    "Hi Thabo! 👋 What are you studying?",
    "- one\n- two\n\n💡 Exam tip: define snake_case words.",
    "Reply *continue* and I'll finish the working.",
    "5'-AUG-CCU-UAA-3'",
  ]) is(s, s);
  is("It costs $50. So $x=5$.", "It costs $50. So x=5.");
  is("", "");
  is(undefined, "");
});
