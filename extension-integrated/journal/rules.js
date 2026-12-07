(() => {
  "use strict";

  const ruleLabel = { 직업: "job", 종족: "species", 소속: "affiliation" };
  const quotePairs = new Map([["'", "'"], ['"', '"'], ["‘", "’"], ["“", "”"]]);
  const unknown = /^(?:나|너|그|그녀|누구|누군가|무엇|비밀|비공개|불명|미상|미정|미확정|미공개|없음|모름|알수없음|아니|아니다|거짓|가짜)$/u;
  // These expressions mark uncertainty, tense, speech and clauses, independent of the
  // vocabulary of names, jobs, species or organisations in a story.
  const contextWord = /^(?:아마도?|어쩌면|혹시|아직|예전(?:에|에는)?|한때|과거(?:에|에는)?|미래(?:에|에는)?|나중에|앞으로|곧|잘|정확히|마치|전직|사실은|아닌|아니라|모르는|모르겠다|같은|지금은|수|수도|일지도|예정|추정|추측|가정|나는|내가|저는|제가|그는|그가)$/u;
  const dependentHead = /^(?:것|거|듯|듯이|셈|뿐|전|후|중|곳|때|줄|경우|정도|상태|모양)$/u;
  // In an unquoted predicate these heads express uncertainty or intention.
  const modalHead = /^(?:가능성|확률|미지수|전망|예상|희망|소망|계획|의향|목표|바람)$/u;
  const clauseEnding = /(?:라고|라며|라는|라면|일까|일지|일지도|인가|였던|었던|였지만|었지만|거나|겠지|겠어|겠어요|습니다|입니다|였다|었다|한다|했다|된다|있다|없다|싶다)$/u;

  // Productive nominal heads give evidence for the contracted copula after a
  // vowel. For other terms a delimited value can be used without this heuristic.
  const nominalCue = {
    직업: /(?:사|가|자|수|부|서|지기)$/u,
    종족: /^인|(?:인|족|민|종|룡|용|령|신|충|체|류|어|귀|수|괴|마|조)$/u,
    소속: /(?:회|대|교|처|부|파|과|소|사|계)$/u
  };
  const transliteratedEnding = /[프크트스츠즈드브그]$/u;
  // Korean transcriptions of consonant + liquid clusters often insert 으 before ㄹ.
  const transcribedLiquidCluster = /[브블프플드들트틀크클그글][라-맇]/u;

  function hasNounCue(label, head) {
    return nominalCue[label].test(head) || (head.length > 1 && transliteratedEnding.test(head)) ||
      (label === "종족" && transcribedLiquidCluster.test(head));
  }

  function endsInConsonant(word) {
    const syllable = word.charCodeAt(word.length - 1);
    return syllable >= 0xac00 && syllable <= 0xd7a3 && (syllable - 0xac00) % 28 !== 0;
  }

  function nounPhrase(text) {
    if (!/^[가-힣A-Za-z]+(?: [가-힣A-Za-z]+)*$/u.test(text)) return false;
    const words = text.split(" ");
    return !dependentHead.test(words.at(-1)) &&
      words.every(word => !unknown.test(word) && !contextWord.test(word) && !clauseEnding.test(word));
  }

  function quotedBefore(text, suffix) {
    const close = quotePairs.get(text[0]);
    if (!close) return null;
    const end = text.indexOf(close, 1);
    const value = text.slice(1, end);
    return end > 1 && suffix.test(text.slice(end + 1)) && nounPhrase(value) ? value : null;
  }

  function uncertain(reason) {
    return { kind: "uncertain", reason };
  }

  function introduction(body, sentence) {
    const field = /^개체 이름[ \t]*[:：][ \t]*(.*)$/u.exec(body);
    if (field) {
      const token = field[1];
      const name = quotedBefore(token, /^$/u) ?? (/^[가-힣A-Za-z]+$/u.test(token) && nounPhrase(token) ? token : null);
      return name ? { kind: "name", name, referent: "label", ruleId: "name.label", sentence } :
        uncertain("항목 표기에서 이름을 확정할 수 없습니다.");
    }
    const nameOf = /^그 ([가-힣]+)의 이름은 (.+)$/u.exec(body);
    const namedAs = /^그 ([가-힣]+?)(?:은|는) (.+(?:라는 이름을 가지고 있다))$/u.exec(body);
    const match = nameOf ?? namedAs;
    if (!match) return null;
    const name = quotedBefore(match[2], nameOf ? /^(?:이)?다$/u : /^(?:이)?라는 이름을 가지고 있다$/u);
    if (!name) return uncertain("짝이 맞는 따옴표로 이름을 표시한 단정형 소개가 필요합니다.");
    // Unspecified descriptions may refer to the same entity as another introduction.
    const referent = match[1] === "늑대" || match[1] === "식물" ? match[1] : "개체";
    return { kind: "name", name, referent, ruleId: nameOf ? "name.quoted" : "name.quotedPossession", sentence };
  }

  function barePhrase(text, label) {
    if (!nounPhrase(text)) return false;
    // Unquoted personal traits take one word. An organisation may have nominal
    // modifiers. Reject particles/connectives introducing a second assertion.
    const words = text.split(" ");
    if (modalHead.test(words.at(-1))) return false;
    if (words.length > 1 && label !== "소속") return false;
    return words.slice(0, -1).every(word => !/(?:은|는|을|를|에서|에게|고서|지만|이며|이었던|했던)$/u.test(word));
  }

  function predicateValue(predicate, label) {
    if (quotePairs.has(predicate[0])) return quotedBefore(predicate, /^(?:이)?다$/u);
    if (!predicate.endsWith("다")) return null;
    const explicitCopula = predicate.endsWith("이다");
    const value = predicate.slice(0, explicitCopula ? -2 : -1);
    if (!barePhrase(value, label)) return null;
    const head = value.split(" ").at(-1);
    if (explicitCopula) {
      // A lexical -이 in agent nouns can look exactly like the copula.
      if (label === "직업" && /(?:잡|쟁|장)$/u.test(value)) return null;
      // For a species, C+이다 could equally be a stem ending in 이 followed by 다.
      if (label === "종족" && endsInConsonant(head) && !hasNounCue(label, head)) return null;
      return value;
    }
    // Reject interrupted/copied predicates, including formal verb endings.
    if (/(?:입니|습니|겠니|아니|고프|슬프|아프)$/u.test(value)) return null;
    return !endsInConsonant(head) && hasNounCue(label, head) ? value : null;
  }

  function statement(sentence) {
    const body = sentence.replace(/[.。]$/u, "");
    const name = introduction(body, sentence);
    if (name) return name;

    const age = /^(나는|내 나이는|([가-힣]+)의 나이는) (0|[1-9][0-9]*)(?:세다|세이다|살이다)$/u.exec(body);
    if (age && (!age[2] || nounPhrase(age[2]))) {
      return { kind: "fact", subject: age[2] ?? null, label: "나이", value: age[3] + "세",
        ruleId: age[2] ? "age.named" : "age.self", sentence };
    }
    const member = /^나는 (.+) 소속이다$/u.exec(body);
    if (member) {
      const value = quotedBefore(member[1], /^$/u) ?? (barePhrase(member[1], "소속") ? member[1] : null);
      if (value) return { kind: "fact", subject: null, label: "소속", value, ruleId: "affiliation.member", sentence };
    }
    const trait = /^(내|([가-힣]+)의) (직업은|종족은|소속은) (.+)$/u.exec(body);
    if (!trait || (trait[2] && !nounPhrase(trait[2]))) return null;
    const label = trait[3].slice(0, -1);
    const value = predicateValue(trait[4], label);
    if (!value) return uncertain("단정된 " + label + " 값을 구분할 수 없습니다. 확실한 값은 따옴표로 경계를 표시해 주세요.");
    return { kind: "fact", subject: trait[2] ?? null, label, value,
      ruleId: ruleLabel[label] + (trait[2] ? ".named" : ".self"), sentence };
  }

  function timelineStatement(sentence) {
    const body = sentence.replace(/[.。]$/u, "");
    const now = /^이제 내 (직업|소속)은 (.+)$/u.exec(body);
    if (now) {
      const [, label, predicate] = now;
      const value = predicateValue(predicate, label);
      if (!value) return uncertain("변경된 " + label + "의 현재 값을 확정할 수 없습니다.");
      return { kind: "change", subject: null, label, value, ruleId: ruleLabel[label] + ".now", sentence };
    }
    const transition = /^내 (직업|소속)은 (.+?)에서 (.+?)(?:으로|로) (?:바뀌었다|변경되었다)$/u.exec(body);
    if (transition) {
      const [, label, before, after] = transition;
      const from = quotedBefore(before, /^$/u);
      const value = quotedBefore(after, /^$/u);
      if (!from || !value) return uncertain("변경 전후의 값을 각각 따옴표로 구분해 주세요.");
      return { kind: "change", subject: null, label, from, value, ruleId: ruleLabel[label] + ".transition", sentence };
    }
    return statement(sentence);
  }

  function parseText(text, parseSentence) {
    const sentences = text.trim().split(/(?<=[.。])\s+|[\r\n]+/u).map(part => part.trim()).filter(Boolean);
    const statements = sentences.map(parseSentence);
    const ambiguous = statements.find(item => item?.kind === "uncertain");
    if (ambiguous) return [ambiguous];
    return statements.length && statements.every(Boolean) ? statements : [];
  }

  // A passage is a single completed narrative sentence. Mixed messages, quoted
  // speech and other tenses need an interpretation this grammar cannot supply.
  const maxElapsedYears = 1000;
  function readElapsed(text) {
    if (typeof text !== "string") return null;
    const sentence = text.trim();
    const body = sentence.replace(/[.。]$/u, "");
    const named = /^([가-힣A-Za-z]+?)(?:(?:과|와) ([가-힣A-Za-z]+))?에게 ([1-9][0-9]{0,3})년(?:이|의 시간이) (?:흘렀다|지났다)$/u.exec(body);
    const general = /^(?:(?:그로부터|이후) )?([1-9][0-9]{0,3})년이 (?:흘렀다|지났다)$/u.exec(body);
    if (!named && !general) return null;
    const years = Number(named ? named[3] : general[1]);
    if (years > maxElapsedYears) return null;
    const names = named ? [named[1], named[2]].filter(Boolean) : [];
    if (names.some(name => !nounPhrase(name) || /^(?:모두|우리|그들|모두들|당신|자신|각자)$/u.test(name))) return null;
    return { years, names, sentence, ruleId: named ? "time.named" : "time.elapsed" };
  }

  window.ZetaJournal.readStatements = text => parseText(text, statement);
  window.ZetaJournal.readTimelineStatements = text => parseText(text, timelineStatement);
  window.ZetaJournal.readElapsed = readElapsed;
})();
