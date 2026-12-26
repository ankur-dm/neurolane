// Hides secrets in text taken from a project before an agent, a log or a committed file gets it.
// It goes by what a value is called (password, token, api key) and by what it looks like (random
// characters), so it needs no list of providers. When in doubt it hides: a harmless value hidden
// costs little. Lines are never added or removed, so line numbers stay right.
export const HIDDEN = '<hidden>';

const SECRET = /^(?:pass(?:word|wd|phrase|code)|pwd|secret|token|credentials?|authorization|cookie|salt|dsn|connection string|(?:api|access|private|secret|signing|encryption|master|account|auth|shared|service|client|app|license|webhook) (?:key|secret))s?$/i;
const TAIL = /^(?:value|text|raw|base64|b64|enc|\d+)$/i;
const isPassword = (name) => /pass|pwd|secret/i.test(name);
// By its last words, so DB_PASSWORD and botToken are secrets, and token_budget and tokenType are not.
function isSecretName(name) {
  const w = name.replace(/([a-z\d])([A-Z])/g, '$1 $2').replace(/([A-Z])([A-Z][a-z])/g, '$1 $2').split(/[^A-Za-z\d]+/).filter(Boolean);
  if (w.length > 1 && TAIL.test(w[w.length - 1])) w.pop();
  const last = w[w.length - 1] || '';
  if (/^tokens$/i.test(last)) return false; // counts them, or lists them: those look random
  return SECRET.test(last) || SECRET.test(w.slice(-2).join(' ')) || /^(apikey|secretkey|accesskey|privatekey)$/i.test(last) || /^pass$/i.test(last) && /[a-z][A-Z]|[_.-]/.test(name.split(' ').pop());
}
// A pointer to a secret isn't one: ${DB_PASS}, {{ token }}, %PASS%, an env lookup, an empty word.
const HARMLESS = /^(?:\$[\w{(]|\{\{|<[^>]*>|%\w+%$|#\{|(?:process|import\.meta)\.env\b|os\.(?:environ|getenv)|(?:null|none|nil|undefined|true|false|yes|no|\*+|x{3,}|\.{3})$)/i;
const harmless = (name, v) => !v.trim() || HARMLESS.test(v) || !isPassword(name) && /^[\d.,\s]{1,9}$/.test(v); // "token: 4000" counts something

// Random characters change kind (lower, upper, digit) far more often than words, paths and names do.
export function looksRandom(s) {
  if (s.length < 20 || !/\d/.test(s) || !/[a-z]/i.test(s)) return false;
  let turns = 0;
  for (let i = 1; i < s.length; i++) if (/[a-z][A-Z\d]|[A-Z]\d|\d[A-Za-z]/.test(s[i - 1] + s[i])) turns++;
  return turns / s.length >= 0.22;
}

const PROSE = /\.(md|mdx|markdown|txt|rst|adoc|org|html?|log)$/i;
const CONFIG = /\.(json[5c]?|jsonl|ya?ml|toml|ini|cfg|conf|config|properties|xml|plist|tfvars|tfstate)$|(^|\/)\.[\w.-]+$/i;
const SHELL = /\.(sh|bash|zsh|fish|ps1|bat|cmd|mk)$|(^|\/)[^/.]+$/i;
const HINT = /pass|pwd|secret|token|cred|key|auth|cookie|salt|dsn|connection/i;
// A name, then what joins it to its value: = : := => == , || ?? or a call, past a closing quote and a type.
// Every part is bounded: a line can be a whole minified file.
const JOIN = /(?<![\w$.-])([A-Za-z_$][\w$.-]{0,79}(?: [A-Za-z][\w-]{0,39})?)(?![\w$.-])(["'`\])]{0,4}[ \t]{0,40}(?::[ \t]{0,9}[A-Za-z][\w<>|.[\]? ]{0,60}=(?![=>])|:=|=>|={1,3}|:(?!:)|,|\|\||\?\?|\()[ \t]{0,40}(?:[A-Za-z][\w$.]{0,60}\()?[ \t]{0,40})/g;
const QUOTED = /([rbfuL@$]{0,2})("""|'''|\\?["'`])((?:\\[^"'`]|(?!\2)[^\n\\])*)/y;

function redactLine(line, kind) {
  let out = '', at = 0, counted = 0, quotes = 0, opener = '', flow = false;
  JOIN.lastIndex = 0;
  for (let m = JOIN.exec(line); m; m = JOIN.exec(line)) {
    const [, name, join] = m, from = m.index + m[0].length;
    if (!isSecretName(name)) { JOIN.lastIndex = m.index + name.length + 1; continue; }
    for (; counted < m.index; counted++) { if ('"\'`'.includes(line[counted])) { if (quotes++ % 2 === 0) opener = line[counted]; } if (line[counted] === '{') flow = true; }
    const open = quotes % 2 === 1;
    if (open && line[from] === opener && !/["'`]/.test(join)) continue; // "password: " ends here: a prompt
    QUOTED.lastIndex = from;
    const q = QUOTED.exec(line);
    let a = from, z = from;
    if (q) {
      const v = q[3], compared = /==|=>|,|\(/.test(join);
      a = from + q[1].length + q[2].length; z = a + v.length;
      // `token === "identifier"`, `token("(")`: a word of the language, not a value to keep quiet.
      if (harmless(name, v) || !isPassword(name) && (v.length < 6 || compared && /^[a-z_ -]+$/i.test(v)) || compared && /\s/.test(v)) continue;
    } else {
      const rest = line.slice(from);
      if (/[,(|?]/.test(join) || /^[[{|>&*]/.test(rest) || HARMLESS.test(rest.trim())) continue;
      const word = rest.match(/^[^\s;&,"'`)}\]]*/)[0];
      const tight = /[=:]$/.test(join) && !/^[ \t]/.test(join);
      const whole = kind === 'config' && !open && !flow && !/^["']/.test(join) ? rest.replace(/\s+$/, '') : word;
      if (harmless(name, whole)) continue;
      const hide = kind === 'config' || open && tight || kind === 'shell' && tight
        || kind === 'prose' && !/[()[\]]/.test(word) && (/=/.test(join) || /\d/.test(word) || !rest.slice(word.length).trim());
      if (!hide) continue;
      z = from + whole.length;
    }
    out += line.slice(at, a) + HIDDEN; at = z;
    JOIN.lastIndex = Math.max(z, m.index + 1);
  }
  return out + line.slice(at);
}

// `file` says how to read a value without quotes: in a config file it runs to the end of the line,
// in code it is an expression, in prose it may be the next word of a sentence.
export function redact(text, file = '') {
  let t = String(text ?? '');
  if (t.length < 6) return t;
  const kind = PROSE.test(file) ? 'prose' : CONFIG.test(file) ? 'config' : SHELL.test(file) ? 'shell' : 'code';
  if (t.includes('PRIVATE KEY')) t = t.replace(/(-----BEGIN [A-Z ]*PRIVATE KEY[A-Z ]*-----)([\s\S]*?)(?=-----END|$(?![\s\S]))/g, (m, a, b) => a + HIDDEN + b.replace(/\\n|[^\n]+/g, ''));
  if (t.includes('://')) t = t.replace(/(\b[a-z][\w+.-]{0,30}:\/\/[^\s:/@"'`<>]{0,200}):([^\s/@"'`]{1,400})@/gi, (m, a, b) => (HARMLESS.test(b) ? m : `${a}:${HIDDEN}@`));
  if (HINT.test(t)) {
    const lines = t.split('\n');
    let block = -1; // inside the text of `password: |`, by its indent
    for (let i = 0; i < lines.length; i++) {
      const l = lines[i], ind = l.search(/\S/);
      if (block >= 0) { if (ind > block) { lines[i] = l.slice(0, ind) + HIDDEN; continue; } if (ind >= 0) block = -1; }
      if (!HINT.test(l)) continue;
      const b = kind === 'config' && l.match(/^\s*(?:- )?["']?([\w.-]+)["']?:\s*[|>][-+\d]*\s*$/);
      if (b && isSecretName(b[1])) { block = ind; continue; }
      lines[i] = redactLine(l, kind)
        .replace(/(\s--)([a-z][\w-]{0,60})(\s{1,9})([^\s"'`-][^\s"'`]*)/gi, (m, d, name, sp, v) => (isSecretName(name) && !HARMLESS.test(v) ? d + name + sp + HIDDEN : m))
        .replace(/<([A-Za-z][\w.:-]{0,80})>([^<>]{1,2000})<\/\1>/g, (m, name, v) => (isSecretName(name) && !HARMLESS.test(v.trim()) ? `<${name}>${HIDDEN}</${name}>` : m))
        .replace(/((?:identified by|password)\s+)(['"])([^'"]+)\2/gi, (m, a, q) => a + q + HIDDEN + q);
    }
    t = lines.join('\n');
    // The name and its value side by side: `- name: DB_PASSWORD`, `value: x`; key="apiToken" value="x".
    t = t.replace(/(\b(?:name|key|id)["']?\s*[:=]\s*["']?)([\w.-]{1,120})(["']?,?\s{1,60}["']?value["']?\s*[:=]\s*)(?:(["'])([^"'\n]+)\4|([^\s"',}>]+))/gi, (m, a, name, mid, q, v1, v2) => (isSecretName(name) && !HARMLESS.test(v1 || v2) ? `${a}${name}${mid}${q || ''}${HIDDEN}${q || ''}` : m));
  }
  t = t.replace(/\b(Bearer|Basic)(\s+)([\w+/.~=-]{8,})/g, (m, a, sp, v) => (/\d|[a-z][A-Z]/.test(v) ? a + sp + HIDDEN : m));
  // Whatever it is called: random characters. A path is judged part by part; a link to a commit is no secret.
  return t.replace(/[A-Za-z\d+/=_-]{20,}/g, (m) => (/\/(?:commit|blob|tree)\/[0-9a-f]{40}(?:\/|$)/.test(m) ? m : m.includes('/') && /(^|\/)[a-z_-]{2,}(\/|$)/i.test(m) ? m.split('/').map((p) => (looksRandom(p) ? HIDDEN : p)).join('/') : looksRandom(m) ? HIDDEN : m));
}
