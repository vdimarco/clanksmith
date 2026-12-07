// Reproducible finite random 3-SAT experiments. A variable is a 1-based signed integer.
import { createHash } from "node:crypto";

function generator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function formula(random, n, m) {
  const clauses = new Map();
  while (clauses.size < m) {
    const variables = new Set();
    while (variables.size < 3) variables.add(1 + Math.floor(random() * n));
    const clause = [...variables].sort((a,b) => a-b).map(v => random() < 0.5 ? v : -v);
    clauses.set(clause.join(","), clause);
  }
  return [...clauses.values()];
}

function satisfies(clauses, mask) {
  return clauses.every(clause => clause.some(lit => Boolean(mask & (1 << (Math.abs(lit) - 1))) === (lit > 0)));
}

export function dpll(clauses, values = []) {
  const reduced = [];
  for (const clause of clauses) {
    const pending = clause.filter(lit => values[Math.abs(lit)] === undefined);
    if (clause.some(lit => values[Math.abs(lit)] === (lit > 0))) continue;
    if (!pending.length) return null;
    reduced.push(pending);
  }
  if (!reduced.length) return values;
  const unit = reduced.find(clause => clause.length === 1);
  const literal = (unit || reduced[0])[0];
  const choices = unit ? [literal > 0] : [true, false];
  for (const choice of choices) {
    const next = values.slice();
    next[Math.abs(literal)] = choice;
    const solution = dpll(reduced, next);
    if (solution !== null) return solution;
  }
  return null;
}

export function satTrial({ variables, clauses, seed }) {
  if (![6, 8, 10].includes(variables) || ![3*variables, Math.round(4.25*variables), 5*variables].includes(clauses)
    || !Number.isInteger(seed) || seed < 1 || seed > 4) throw new Error("Unknown SAT trial parameters");
  const random = generator(seed + 1000 * variables + 100000 * clauses);
  const digest = createHash("sha256");
  let sat = 0;
  for (let i=0; i<64; i++) {
    const instance = formula(random, variables, clauses);
    let count = 0;
    for (let mask=0; mask < 2 ** variables; mask++) if (satisfies(instance, mask)) count++;
    const witness = dpll(instance);
    if ((witness !== null) !== (count > 0)) throw new Error("Decision mismatch at instance " + i);
    if (witness) {
      const mask = witness.reduce((bits, value, v) => value ? bits | (1 << (v - 1)) : bits, 0);
      if (!satisfies(instance, mask)) throw new Error("Invalid certificate at instance " + i);
      sat++;
    }
    digest.update(JSON.stringify([instance, count]) + "\n");
  }
  return { protocol: "clanksmith-3sat-v1", variables, clauses, seed, instances: 64, satisfiable: sat, unsatisfiable: 64-sat,
    decisionsCrossChecked: 64, certificatesChecked: sat, formulaAndModelCountSha256: digest.digest("hex") };
}
