/* 人工智能系统集成 · 理论自测练习 —— 纯前端，无需联网 */
(function () {
  'use strict';

  var PAPERS = (window.QUIZ_DATA && window.QUIZ_DATA.papers) || [];
  var KEY = window.ANSWER_KEY || {};
  var META = window.ANSWER_META || {};
  var EXAM_SECONDS = 90 * 60;
  /* 单题库模式（pid=T）。v3.30.0 换成新赛项 1000 题题库，旧 T#1..T#1445 的错题/笔记
     会错位套到新题上，故存储升为 aitp.v3 独立起存；旧数据仍留在 aitp.v2，不自动删除 */
  var LS = 'aitp.v3';

  var ALL = [];
  var BY_ID = {};
  var QMAP = {};
  /* 题号索引必须分卷：每卷都从 1 开始编号，共用一张表会让后一卷的同号题永远取不到 */
  var NMAP = {};   /* NMAP[pid][n] -> 题目 */
  var MAXN = {};   /* MAXN[pid] -> 该卷最大题号 */
  var TYPES = ['single', 'multi', 'judge'];
  PAPERS.forEach(function (p) {
    BY_ID[p.id] = p;
    NMAP[p.id] = {};
    MAXN[p.id] = 0;
    p.questions.forEach(function (q) {
      q.pid = p.id;
      q.key = p.id + '#' + q.n;
      ALL.push(q);
      QMAP[q.key] = q;
      NMAP[p.id][q.n] = q;
      if (q.n > MAXN[p.id]) MAXN[p.id] = q.n;
    });
  });

  /* 题号显示：官方卷沿用 #n（用户已习惯）；其余卷必须带卷前缀，否则两卷 #1 无法区分 */
  function gid(q) { return q.pid === 'T' ? '#' + q.n : q.pid + '#' + q.n; }
  /* 混排场景（错题本 / 笔记 / 搜索 / 打印 / 回顾列表）一律带卷前缀 */
  function gidFull(q) { return q.pid + '#' + q.n; }
  function bankTitle(pid) { return BY_ID[pid] ? BY_ID[pid].title : String(pid); }

  function shuffle(arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }
  /* v3.34.0 选项乱序：不重排字母，只重排「显示位置」。
     内部一律沿用原字母（答案、选项备注、判分比对全绑原字母），屏幕上位置标签按显示顺序重新编号，
     所以只需要一张「显示位 → 原下标」的排列表。排列用「题 key + 会话种子」确定性洗牌：
     刷新、断点续做、翻回上一题，同一题的排列都不变，已选/正确答案不会因为重绘而漂移。 */
  function hashStr(s) {
    var h = 2166136261, i;
    for (i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = (h * 16777619) >>> 0; }
    return h >>> 0;
  }
  function seededShuffleIdx(n, seedStr) {
    var idx = [], i;
    for (i = 0; i < n; i++) idx.push(i);
    var s = hashStr(seedStr) || 1;
    for (i = n - 1; i > 0; i--) {
      /* xorshift32：同一种子必然跑出同一排列，Math.random 做不到可复现 */
      s ^= s << 13; s >>>= 0; s ^= s >>> 17; s ^= s << 5; s >>>= 0;
      var j = s % (i + 1);
      var t = idx[i]; idx[i] = idx[j]; idx[j] = t;
    }
    return idx;
  }
  function optPermRaw(q, on, seed) {
    var n = (q && q.o && q.o.length) || 0, idx = [], i;
    for (i = 0; i < n; i++) idx.push(i);
    /* 判断题的「正确 / 错误」顺序本身有语义，打乱只会把人绕晕；选项 ≤1 个同理 */
    if (!on || n < 2 || q.t === 'judge') return idx;
    return seededShuffleIdx(n, q.key + '@' + (seed || 0));
  }
  function optPermOf(q) { return optPermRaw(q, sess && sess.optShuffle, sess && sess.optSeed); }
  /* 原字母串 → 屏幕标签串（按显示顺序升序）。例：原答案 C 被排到显示第 1 位 → 显示 'A' */
  function dispTagRaw(q, str, on, seed) {
    var s2 = (str || '').toUpperCase();
    if (!s2) return '';
    var perm = optPermRaw(q, on, seed), out = [];
    perm.forEach(function (origI, dispI) {
      if (s2.indexOf(letterAt(origI)) >= 0) out.push(letterAt(dispI));
    });
    return out.join('') || s2;
  }
  function dispTag(q, str) { return dispTagRaw(q, str, sess && sess.optShuffle, sess && sess.optSeed); }

  function byPaperNo(a, b) {
    if (a.pid !== b.pid) return a.pid < b.pid ? -1 : 1;
    return a.n - b.n;
  }
  function typeLabel(t) { return t === 'multi' ? '多选题' : (t === 'judge' ? '判断题' : '单选题'); }

  /* ---------------- storage ---------------- */
  function readDB() {
    var d = null;
    try { d = JSON.parse(window.localStorage.getItem(LS) || 'null'); } catch (e) { d = null; }
    if (!d || typeof d !== 'object') d = {};
    d.papers = d.papers || {};
    d.wrong = d.wrong || {};
    d.wrongFixed = d.wrongFixed || {};   /* 已订正的题留的累计次数底账（v3.15.0），不计入错题本 */
    d.wrongGone = d.wrongGone || {};     /* v3.32.0 手动移除的墓碑：自愈补录时跳过，避免「移除了又被补回来」 */
    d.wrongDone = d.wrongDone || {};     /* v3.33.0 已订正档案：答对即从待订正移出，记录留在这里可回顾 */
    d.spot = d.spot || {};       /* v3.24.0 待抽查池：慢答/难题答对也进池，见 SPOT_CFG */
    d.fav = d.fav || {};
    d.notes = d.notes || {};     /* 逐题笔记：{'T#123': {t:'正文', at, up}}，随备份导出/导入 */
    d.overrides = d.overrides || {};
    d.history = d.history || [];
    d.settings = d.settings || {};
    return d;
  }
  var db = readDB();
  var memOnly = false;
  function save() {
    if (memOnly) return;
    try { window.localStorage.setItem(LS, JSON.stringify(db)); }
    catch (e) {
      /* 存储空间不足：逐条丢弃最旧的学习记录（大快照占空间）后重试，避免整个进度静默失效 */
      for (var i = 0; i < 50 && db.history.length; i++) {
        db.history.shift();
        try {
          window.localStorage.setItem(LS, JSON.stringify(db));
          toast('存储空间不足，已自动清理 ' + (i + 1) + ' 条最旧的学习记录');
          return;
        } catch (e2) {}
      }
      memOnly = true;
      toast('浏览器存储空间不足，本次进度可能无法保存，请导出学习记录备份');
    }
  }
  /* v3.32.0 错题自愈：主记录（db.wrong）丢了、但订正底账（db.wrongFixed）还在的题，
     说明「这题确实错过、只是答对时被旧逻辑从错题本删掉了」。重新补回主记录，
     cnt 取订正前的累计错次数，保证错题本不会因为后来答对而整条消失。
     手动「移除」会写 db.wrongGone 墓碑，这里跳过，不会把用户主动清掉的题补回来。
     v3.33.0 起答对会把题移进 db.wrongDone（已订正档案），那是正常归档不是丢失，所以跳过；
     只有「既不在待订正、也不在档案、还没墓碑」的才补——这部分是旧版本留下的孤儿数据。 */
  function healWrong() {
    var added = 0;
    Object.keys(db.wrongFixed || {}).forEach(function (k) {
      var f = db.wrongFixed[k] || {};
      var q = QMAP[k];
      if (!q || db.wrong[k] || db.wrongGone[k] || db.wrongDone[k]) return;
      db.wrong[k] = {
        pid: f.pid || q.pid, n: f.n || q.n,
        at: f.at || Date.now(), last: f.at || Date.now(),
        cnt: Math.max(1, f.c || 1), heal: 1
      };
      added++;
    });
    if (added) save();
    return added;
  }

  function pstate(pid) {
    var s = db.papers[pid];
    if (!s) {
      s = { answers: {}, flags: {}, sessions: {} };
      db.papers[pid] = s;
    }
    if (!s.sessions) {
      // v1 -> v2 迁移：原来的整卷状态变成 sessions.all
      var sessions = {};
      if (s.order || s.mode || (s.answers && Object.keys(s.answers).length)) {
        sessions.all = {
          idx: s.idx || 0, mode: s.mode || 'practice', order: s.order || null,
          random: !!s.random, done: !!s.done, score: (s.score == null ? null : s.score),
          total: s.total || 0, used: s.used || 0, deadline: s.deadline || 0, at: 0
        };
      }
      s.sessions = sessions;
      delete s.idx; delete s.mode; delete s.done; delete s.score; delete s.used;
      delete s.deadline; delete s.types; delete s.random; delete s.order; delete s.total;
    }
    return s;
  }

  function modState(pid, mod) {
    var s = pstate(pid);
    var ms = s.sessions[mod];
    if (!ms) {
      ms = { idx: 0, mode: '', order: null, random: false, done: false, score: null,
             total: 0, used: 0, deadline: 0, at: 0 };
      s.sessions[mod] = ms;
    }
    return ms;
  }

  function moduleQuestions(p, mod) {
    if (mod === 'all') return p.questions.slice();
    if (mod === 'mock' || mod === 'random') {
      /* 模拟考试 / 全库随机：题目列表存在模块会话的 order 里 */
      var mstate = pstate(p.id).sessions[mod];
      return (mstate && mstate.order) ? mstate.order.map(function (k) { return QMAP[k]; }).filter(Boolean) : [];
    }
    return p.questions.filter(function (q) { return q.t === mod; });
  }

  function modLabel(mod) {
    if (mod === 'mock') return '模拟考试';
    if (mod === 'random') return '全库随机';
    return mod === 'all' ? '整套模拟' : typeLabel(mod);
  }

  function examLimit(n) {
    return Math.max(300, Math.round(EXAM_SECONDS * n / 100));
  }

  /* 清空某模块（按题型）已答答案与标记，并重置该模块会话 */
  function clearModuleAnswers(p, mod) {
    var st = pstate(p.id);
    moduleQuestions(p, mod).forEach(function (q) {
      delete st.answers[q.key];
      delete st.flags[q.key];
    });
    /* v3.37.0 副本的独立作答键（原 key@r序号）一并清掉，否则重做后仍显示已答 */
    Object.keys(st.answers).forEach(function (k) { if (k.indexOf('@r') >= 0) delete st.answers[k]; });
    if (st.sessions[mod]) {
      var ms = st.sessions[mod];
      ms.order = null; ms.idx = 0; ms.done = false; ms.score = null; ms.total = 0;
      ms.used = 0; ms.deadline = 0; ms.random = false; ms.at = 0;
      ms.tally = {}; ms.repeats = {};
    }
    save();
  }

  /* 清空整卷已答答案与标记，并重置全部模块会话 */
  function clearPaperAnswers(pid) {
    var st = pstate(pid);
    Object.keys(st.answers).forEach(function (k) { delete st.answers[k]; });
    Object.keys(st.flags).forEach(function (k) { delete st.flags[k]; });
    Object.keys(st.sessions).forEach(function (m) {
      var ms = st.sessions[m];
      ms.order = null; ms.idx = 0; ms.done = false; ms.score = null; ms.total = 0;
      ms.used = 0; ms.deadline = 0; ms.random = false; ms.at = 0;
      ms.tally = {}; ms.repeats = {};
    });
    save();
  }

  /* 重做某模块：确认后清空本模块已答再重新开始 */
  function redoModule(pid, mod, mode, random) {
    var p = BY_ID[pid];
    showModal('重做本模块？', '将清空「' + modLabel(mod) + '」的已答答案与标记（错题本、收藏、历史成绩保留），然后重新开始。', '重做', function () {
      clearModuleAnswers(p, mod);
      beginSession(pid, mod, mode, { fresh: true, random: !!random });
    }, '取消');
  }

  function moduleAnswered(pid, mod) {
    var p = BY_ID[pid], s = db.papers[pid];
    if (!p || !s) return 0;
    var n = 0;
    moduleQuestions(p, mod).forEach(function (q) { if (s.answers[q.key]) n++; });
    return n;
  }

  /* ---------------- utils ---------------- */
  var app = document.getElementById('app');
  var toastEl = document.getElementById('toast');
  var toastTimer = null;

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $all(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function cloneTpl(id) {
    return document.getElementById(id).content.firstElementChild.cloneNode(true);
  }
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { toastEl.classList.remove('show'); }, 1900);
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function fmtClock(sec) {
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    if (h > 0) return h + ':' + pad2(m) + ':' + pad2(s);
    return pad2(m) + ':' + pad2(s);
  }
  function fmtUsed(sec) {
    sec = Math.max(0, Math.round(sec));
    var m = Math.floor(sec / 60), s = sec % 60;
    return m > 0 ? m + ' 分 ' + s + ' 秒' : s + ' 秒';
  }
  function letterAt(i) { return 'ABCDEFGH'.charAt(i); }
  function sortedLetters(str) {
    return (str || '').toUpperCase().split('').filter(function (c, i, a) { return 'ABCDEFGH'.indexOf(c) >= 0 && a.indexOf(c) === i; }).sort().join('');
  }
  function correctOf(q) {
    var ov = db.overrides[q.pid];
    if (ov && ov[q.n]) return sortedLetters(ov[q.n]);
    var k = KEY[q.pid];
    return k && k[q.n] ? sortedLetters(k[q.n]) : '';
  }
  function typeName(t) { return t === 'multi' ? '多选题' : (t === 'judge' ? '判断题' : '单选题'); }
  function typeTagClass(t) { return t === 'multi' ? 'tag multi' : (t === 'judge' ? 'tag judge' : 'tag'); }

  /* ---------------- modal ---------------- */
  function showModal(title, text, okText, onOk, cancelText, onCancel, extra) {
    var m = cloneTpl('tpl-modal');
    $('.modal h3', m).textContent = title;
    $('.modal p', m).textContent = text;
    var okBtn = $('.modal .btn-primary', m);
    var cancelBtn = $('.modal .btn:not(.btn-primary)', m);
    okBtn.textContent = okText || '确定';
    cancelBtn.textContent = cancelText || '取消';
    if (extra && extra.text) {
      var eb = el('button', 'btn', extra.text);
      eb.setAttribute('data-act', 'modal-extra');
      okBtn.parentNode.insertBefore(eb, okBtn);
    }
    var root = document.getElementById('modalRoot');
    root.appendChild(m);
    function close() { if (m.parentNode) m.parentNode.removeChild(m); }
    m.addEventListener('click', function (e) {
      var b = e.target.closest('[data-act]');
      if (!b) { if (e.target === m) close(); return; }
      var act = b.getAttribute('data-act');
      if (act === 'modal-ok') { close(); if (onOk) onOk(); }
      else if (act === 'modal-extra') { close(); if (extra && extra.onClick) extra.onClick(); }
      else if (act === 'modal-cancel') { close(); if (onCancel) onCancel(); }
    });
    return close;
  }

  /* ---------------- state ---------------- */
  var route = 'home';
  var pick = { pid: null, mode: 'exam' };
  var sess = null;
  /* v3.11.1 交卷弹窗跳转回调：viewQuiz 渲染时注册（rebuildQuestion 是它内部函数，
     confirmSubmit 在外层拿不到，只能走这个模块级引用；离开答题页时置空防悬挂） */
  var quizJump = null;
  var lastResult = null;
  var revOnlyWrong = true;   /* 默认只回顾错题，正确题按需展开（整卷全量渲染会卡） */
  var revShown = 60;
  var REV_PAGE = 60;
  var tickTimer = null;
  var reviewH = null;

  /* ---------------- 布局方案：a（主操作区）/ b（左右双栏），经典版已移除 ---------------- */
  var LAYOUTS = ['a', 'b'];
  var LAYOUT_NAME = { a: 'A·主操作区', b: 'B·双栏' };
  var LAYOUT_DESC = {
    a: '布局A：单卷满宽主操作区，主入口全部收进首屏',
    b: '布局B：左侧主训练区 + 右侧工具栏，信息密度更高'
  };
  function layout() {
    var v = db.settings && db.settings.layout;
    return LAYOUTS.indexOf(v) >= 0 ? v : 'a';
  }
  function applyLayoutAttr() {
    document.body.setAttribute('data-layout', layout());
  }
  function cycleLayout() {
    var i = LAYOUTS.indexOf(layout());
    var next = LAYOUTS[(i + 1) % LAYOUTS.length];
    (db.settings || (db.settings = {})).layout = next;
    save();
    applyLayoutAttr();
    render();
    toast('已切换到「' + LAYOUT_NAME[next] + '」布局');
  }

  /* ---------------- 夜间模式：light / dark，只手动切，选择跟本机走 ----------------
     与 layout 同一套做法：db.settings 里存一个字符串 + 属性挂到 DOM 上。
     区别是主题挂在 <html>（不是 body）—— html 的底色决定滚动区露出的颜色。 */
  var THEMES = ['light', 'dark'];
  var THEME_ICON = { light: '🌙', dark: '☀️' };
  var THEME_TIP = { light: '切换到夜间模式（纯黑）', dark: '切换到日间模式' };
  var THEME_META = { light: '#3b5bdb', dark: '#000000' };  /* 手机浏览器地址栏颜色 */
  function theme() {
    var v = db.settings && db.settings.theme;
    return THEMES.indexOf(v) >= 0 ? v : 'light';
  }
  function applyTheme() {
    var t = theme();
    document.documentElement.setAttribute('data-theme', t);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute('content', THEME_META[t]);
  }
  function themeName() { return theme() === 'dark' ? '夜间模式（纯黑）' : '日间模式'; }
  function cycleTheme() {
    var next = theme() === 'dark' ? 'light' : 'dark';
    (db.settings || (db.settings = {})).theme = next;
    save();
    applyTheme();
    paintThemeBtn();
    /* 这里故意不调 render()：它会 app.innerHTML='' + scrollTo(0,0)，
       答题答到一半切主题会丢滚动位置和正在写的笔记。主题全靠 CSS 变量，
       属性一变浏览器自己重算，包括 JS 内联写的 var(--warn) 与 style.stroke。 */
    toast('已切换到' + themeName());
  }
  function paintThemeBtn() {
    var b = document.getElementById('btnTheme');
    if (!b) return;
    var t = theme();
    var dark = t === 'dark';
    b.textContent = THEME_ICON[t];
    b.title = THEME_TIP[t];
    b.setAttribute('aria-pressed', dark ? 'true' : 'false');
    b.setAttribute('aria-label', dark ? '日间模式' : '夜间模式');
  }

  /* 本设备名称：备份文件携带，恢复时用于标记错题来源 */
  function deviceName() {
    var st = db.settings || (db.settings = {});
    if (!st.deviceName) {
      st.deviceName = '设备-' + Math.random().toString(36).slice(2, 6).toUpperCase();
      save();
    }
    return st.deviceName;
  }

  function cur() { return sess.qs[sess.idx]; }
  /* v3.37.0 插队重练副本独立作答键：
     原题始终用 q.key，副本（isRepeat）用「原 key@r序号」，各存各的答案。
     副本答对只算副本，不改原题对错、分数、错题本状态；副本答错也只加错题次数。 */
  function akey(q) { return (q && q.isRepeat) ? q.key + '@r' + (q._rn || 1) : ((q && q.key) || ''); }

  /* ---------------- session ---------------- */
  function enterQuiz(pid, mod, mode, st, ms, list) {
    var p = BY_ID[pid];
    sess = {
      pid: pid, mod: mod, title: p.title + ' · ' + modLabel(mod),
      mode: mode, qs: list, answers: st.answers, flags: st.flags,
      idx: Math.min(ms.idx || 0, list.length - 1),
      st: st, ms: ms, persist: true, startAt: Date.now(), pending: {},
      deadline: mode === 'exam' ? ms.deadline : 0, limit: examLimit(list.length),
      random: !!ms.random, done: false,
      /* 模块会话没定过（新模块）就跟随全局偏好：用户在整套模拟里开了乱序，
         切到多选题不该被悄悄关掉；自己点过开关的模块以模块自己的为准 */
      optShuffle: (ms.optShuffle == null ? !!db.settings.optShuffle : !!ms.optShuffle),
      optSeed: ms.optSeed || (ms.optSeed = Date.now() % 1000000000),  /* 同一模块会话内排列固定 */
      /* v3.37.0 tally / repeats 存进模块会话：刷新续做后交卷扫描不会把同一题再计一次错，
         副本插入上限（3 次）也照旧生效 */
      tally: ms.tally || (ms.tally = {}),
      repeats: ms.repeats || (ms.repeats = {})
    };
    route = 'quiz';
    render();
  }

  /* v3.20.0 order → 题对象列表：order 里可能含插队产生的重复 key，
     第二次及以后出现的克隆成 isRepeat 实例（否则同一引用无法区分原位/重练两次作答）。
     v3.37.0 每个副本按出现次序带 _rn（1 起），与 akey(q) 的作答键一一对应，刷新/续做后不变。 */
  function orderToList(order) {
    var list = [], seenK = {};
    (order || []).forEach(function (k) {
      var q = QMAP[k];
      if (!q) return;
      if (seenK[k]) {
        q = Object.assign({}, q, { isRepeat: true, _rn: seenK[k] });
        seenK[k] = seenK[k] + 1;
      } else seenK[k] = 1;
      list.push(q);
    });
    return list;
  }

  function beginSession(pid, mod, mode, cfg) {
    var p = BY_ID[pid];
    var st = pstate(pid);
    var ms = modState(pid, mod);
    cfg = cfg || {};
    var fresh = cfg.fresh || !ms.order;
    if (fresh) {
      var qs = moduleQuestions(p, mod);
      if (cfg.random) shuffle(qs);
      ms.order = qs.map(function (q) { return q.key; });
      ms.total = qs.length;
      ms.idx = 0;
      ms.done = false;
      ms.score = null;
      ms.used = 0;
      ms.mode = mode;
      ms.random = !!cfg.random;
      ms.deadline = mode === 'exam' ? Date.now() + examLimit(qs.length) * 1000 : 0;
      ms.at = Date.now();
      ms.tally = {};    /* v3.37.0 新会话：本场错题计数清零 */
      ms.repeats = {};  /* v3.37.0 新会话：插队副本计数清零 */
    } else {
      if (!ms.total) ms.total = ms.order.length;
      ms.mode = mode;
      if (mode !== 'exam') {
        ms.deadline = 0;
      } else if (!ms.deadline) {
        ms.deadline = Date.now() + examLimit(ms.total) * 1000;
      } else if (ms.deadline < Date.now()) {
        // 考试超时续做：弹窗选择，不再进入后立即自动交卷
        showModal('上次考试已超时', '作答已保存，但考试时间已过。可「重新计时继续」（保留已答，重新给足考试时长），或「重做本卷」（清空本模块已答后重新开始）。',
          '重新计时继续', function () {
            ms.deadline = Date.now() + examLimit(ms.total || ms.order.length) * 1000;
            ms.mode = mode;
            var list = orderToList(ms.order);
            enterQuiz(pid, mod, mode, st, ms, list);
          }, '重做本卷', function () {
            clearModuleAnswers(p, mod);
            beginSession(pid, mod, mode, { fresh: true, random: cfg.random });
          });
        return;
      }
    }
    var list = orderToList(ms.order);
    if (!list.length) {
      list = moduleQuestions(p, mod);
      ms.order = list.map(function (q) { return q.key; });
      ms.total = list.length;
    }
    enterQuiz(pid, mod, mode, st, ms, list);
  }

  /* opts: {limitSec: 固定时长秒数, weighted: 按官方配分计分, mixJump: 临时题组允许题型跳转} */
  function beginSet(qs, title, mode, random, persistOpt, tempKey, opts) {
    opts = opts || {};
    if (random) shuffle(qs);
    var limitSec = opts.limitSec || Math.max(600, qs.length * 54);
    sess = {
      pid: null, mod: null, title: title, mode: mode, qs: qs,
      answers: {}, flags: {}, idx: 0, st: null, ms: null,
      persist: !!persistOpt, tempKey: tempKey || null, startAt: Date.now(), pending: {},
      deadline: mode === 'exam' ? Date.now() + limitSec * 1000 : 0,
      limit: limitSec, done: false, weighted: !!opts.weighted,
      random: !!random, mixJump: !!opts.mixJump,
      optShuffle: (opts.optShuffle == null ? !!db.settings.optShuffle : !!opts.optShuffle),
      optSeed: opts.optSeed || (Date.now() % 1000000000)   /* 选项乱序的洗牌种子 */
    };
    if (tempKey) { db.temp = null; save(); }  /* 新题组替换旧断点 */
    route = 'quiz';
    render();
  }

  function applyOrder(randomize) {
    if (!sess) return;
    var head = sess.qs.slice(0, sess.idx + 1);
    var tail = sess.qs.slice(sess.idx + 1);
    if (randomize) shuffle(tail); else tail.sort(byPaperNo);
    sess.qs = head.concat(tail);
    sess.random = randomize;
    if (sess.persist && sess.ms) {
      sess.ms.order = sess.qs.map(function (q) { return q.key; });
      sess.ms.random = randomize;
      save();
    }
    render();
    toast(randomize ? '已切换：后面的题随机出' : '已切换：后面的题按顺序出');
  }

  /* 选项乱序开关：和「随机 / 顺序」同级，只是洗的是选项而不是题序 */
  function applyOptOrder(on) {
    if (!sess) return;
    sess.optShuffle = !!on;
    /* 每次开启都换种子＝重新洗一遍；关掉时种子留着，再开还是老排列（想再变一次就再点） */
    if (on) sess.optSeed = ((Date.now() % 1000000000) ^ (Math.floor(Math.random() * 997) + 1)) >>> 0;
    /* 记成全局偏好：换模块、下次开新练习都按这个来，不用每次重开 */
    db.settings.optShuffle = !!on;
    if (sess.persist && sess.ms) {
      sess.ms.optShuffle = sess.optShuffle;
      sess.ms.optSeed = sess.optSeed;
    }
    save();
    if (sess.tempKey) persistPos();   /* 临时题组：断点里也记一份，续做时排列不变 */
    render();
    toast(on ? '已切换：选项随机排（判断题不打乱）' : '已切换：选项按原顺序');
  }

  function openPaper(pid, mode) {
    pick.pid = pid;
    pick.mode = mode || 'exam';
    route = 'paper';
    render();
  }

  function remainingSec() {
    if (!sess || !sess.deadline) return 0;
    return Math.max(0, Math.ceil((sess.deadline - Date.now()) / 1000));
  }
  function usedSec() {
    if (!sess) return 0;
    if (sess.mode === 'exam' && sess.deadline) return Math.min(sess.limit || EXAM_SECONDS, (sess.limit || EXAM_SECONDS) - remainingSec());
    return (Date.now() - sess.startAt) / 1000;
  }

  function persistPos() {
    if (sess && sess.flushNote) { try { sess.flushNote(); } catch (e) {} }  /* 笔记兜底落库 */
    if (sess && sess.persist && sess.ms) { sess.ms.idx = sess.idx; sess.ms.at = Date.now(); save(); }
    if (sess && sess.tempKey) {
      /* 临时题组（全库随机/自定义题库）断点：存到 db.temp，首页可继续 */
      db.temp = {
        key: sess.tempKey, title: sess.title, mode: sess.mode,
        order: sess.qs.map(function (q) { return q.key; }), idx: sess.idx,
        answers: sess.answers, flags: sess.flags, deadline: sess.deadline || 0,
        random: !!sess.random, at: Date.now(),
        optShuffle: !!sess.optShuffle, optSeed: sess.optSeed || 0,
        limit: sess.limit || 0, weighted: !!sess.weighted,   /* 断点续做要保住限时与配分口径 */
        tally: sess.tally || {},   /* 已计过错的题：续做交卷时不再重复加次数 */
        repeats: sess.repeats || {}   /* v3.20.0 插队计数：续做后同一道题仍最多再插 3 次 */
      };
      save();
    }
  }

  /* 恢复临时题组（全库随机/自定义题库）的断点 */
  function resumeTemp() {
    var t = db.temp;
    if (!t || !t.order || !t.order.length) { toast('没有可恢复的练习'); return; }
    /* order 里可能有插队产生的重复 key：第二次及以后出现的是重练副本，克隆并标 isRepeat + _rn */
    var qs = [], seenK = {};
    t.order.forEach(function (k) {
      var q = QMAP[k];
      if (!q) return;
      if (seenK[k]) {
        q = Object.assign({}, q, { isRepeat: true, _rn: seenK[k] });
        seenK[k] = seenK[k] + 1;
      } else seenK[k] = 1;
      qs.push(q);
    });
    if (!qs.length) { db.temp = null; save(); toast('题目已失效，请重新开始'); return; }
    sess = {
      pid: null, mod: null, title: t.title, mode: t.mode || 'practice', qs: qs,
      answers: t.answers || {}, flags: t.flags || {},
      idx: Math.min(t.idx || 0, qs.length - 1), st: null, ms: null,
      persist: true, tempKey: t.key, startAt: Date.now(), pending: {},
      deadline: t.deadline || 0, limit: t.limit || examLimit(qs.length), done: false,
      weighted: !!t.weighted, random: !!t.random, tally: t.tally || {},
      optShuffle: (t.optShuffle == null ? !!db.settings.optShuffle : !!t.optShuffle),
      optSeed: t.optSeed || 0,
      repeats: t.repeats || {}   /* v3.20.0 插队计数续上 */
    };
    route = 'quiz';
    render();
    toast('已恢复上次进度');
  }

  /* ---------------- scoring ---------------- */
  /* 官方卷面配分（比赛通知 组卷安排表）：单选 1 分 / 多选 2 分 / 判断 0.5 分。
     只有模拟考（sess.weighted）按配分折算，其余模式仍是"每题 1 分"，
     这样官方卷整套/模块分数口径与历史记录保持同一口径。 */
  var TYPE_SCORE = { single: 1, multi: 2, judge: 0.5 };
  function round1(x) { return Math.round(x * 10) / 10; }

  function evaluate(s) {
    var W = s.weighted ? TYPE_SCORE : null;
    var stat = { single: [0, 0], multi: [0, 0], judge: [0, 0] };
    var score = 0, total = 0, unknown = 0, blank = 0, wrong = [];
    /* v3.20.0 错题插队后同一题可能出现多次：统计按 key 去重，以最后一次作答为准 */
    var seenK = {};
    s.qs.forEach(function (q) {
      if (seenK[q.key]) return;
      seenK[q.key] = 1;
      var w = W ? (W[q.t] || 1) : 1;
      var c = correctOf(q), a = s.answers[q.key] || '';
      total += w;
      stat[q.t][1] += w;
      if (!c) { unknown++; return; }
      if (a === c) { score += w; stat[q.t][0] += w; }
      else { if (!a) blank++; else wrong.push(q); }
    });
    return { score: round1(score), stat: stat, unknown: unknown, blank: blank, wrong: wrong, total: round1(total) };
  }

  /* ---------------- 错题计数（v3.15.0） ----------------
     db.wrong[key] = {pid, n, at:首次答错时间, last:最近答错时间, cnt:累计答错次数, src?, srcAt?}
     老数据没有 cnt，一律按 1 次算（wrongCnt 兜底），不需要迁移。
     db.wrongFixed[key] = {c:订正前累计错次数, at:订正时间, pid, n}：答对时记一笔订正（v3.21.1 起题仍留在错题本），
     用于统计「累计错过多少次」，不影响错题本本身。 */
  function wrongCnt(q) {
    var k2 = q.key || q;
    var w = db.wrong[k2] || (db.wrongDone || {})[k2];   /* v3.33.0 已订正档案里也记着累计错次数 */
    return w ? (w.cnt || 1) : 0;
  }
  /* 错题本里所有题的累计次数之和（不含已订正） */
  function wrongSum(map) {
    var s = 0;
    Object.keys(map || db.wrong).forEach(function (k) {
      var w = (map || db.wrong)[k];
      if (w) s += (w.cnt || 1);
    });
    return s;
  }
  /* 已订正题的累计次数之和 */
  function fixedSum() {
    var s = 0;
    Object.keys(db.wrongFixed || {}).forEach(function (k) { s += (db.wrongFixed[k].c || 0); });
    return s;
  }
  /* 返回该题累计答错次数 */
  function addWrong(q) {
    var w = db.wrong[q.key];
    var now = Date.now();
    /* v3.24.0 抽查池里的题答错：出池进度清零（答错＝没掌握，重新攒快且对） */
    if (db.spot && db.spot[q.key]) { db.spot[q.key].pass = 0; db.spot[q.key].last = now; }
    /* v3.33.0 已订正的题又答错：从档案移回待订正。累计次数接着旧账算（不重置成 1），
       首次答错时间沿用档案里的——「错过几次」必须是一本完整的账。 */
    var done = db.wrongDone[q.key];
    if (!w && done) {
      delete db.wrongDone[q.key];
      /* 题回到待订正，它的累计错次数已落在 cnt 里，底账不再单独留一份（否则统计会重复） */
      delete db.wrongFixed[q.key];
      delete db.wrongGone[q.key];   /* 又错了，撤掉墓碑，允许它正常自愈 */
      db.wrong[q.key] = {
        pid: done.pid || q.pid, n: done.n || q.n,
        at: done.at || now, last: now,
        cnt: (done.cnt || 1) + 1,
        fixN: done.fixN || 0, fixAt: done.fixAt || 0
      };
      if (sess) {
        sess.tally = sess.tally || {}; sess.tally[q.key] = 1;
        if (sess.fixed) delete sess.fixed[q.key];   /* 又错了：本场下次答对要重新记一次订正 */
      }
      save();
      paintNav();
      return db.wrong[q.key].cnt;
    }
    if (!w) {
      delete db.wrongGone[q.key];   /* 又答错了：撤掉墓碑，让它正常回到错题本 */
      db.wrong[q.key] = { pid: q.pid, n: q.n, at: now, last: now, cnt: 1 };
      if (sess) { sess.tally = sess.tally || {}; sess.tally[q.key] = 1; }
      save();
      /* v3.16.0 练习中即时判错后，顶栏「错题本(N)」要跟着 +1，不能等切页面才更新 */
      paintNav();
      return 1;
    }
    /* 同一场会话同一题只计一次：练习模式是「选错即记」，交卷时还会扫一遍全卷，
       不去重就会把一次错记成两次。断点续做的会话把 tally 一起存了，退出重进也不会重记。 */
    if (sess && sess.tally && sess.tally[q.key]) return w.cnt || 1;
    if (sess && sess.fixed) delete sess.fixed[q.key];   /* 又错了：本场下次答对要重新记一次订正 */
    w.cnt = (w.cnt || 1) + 1;
    w.last = now;
    if (sess) { sess.tally = sess.tally || {}; sess.tally[q.key] = 1; }
    save();
    paintNav();   /* v3.16.0 同上：重复答错次数变化也实时反映到顶栏 */
    return w.cnt;
  }
  /* v3.37.0 插队副本又答错：原题的错题记录已在错题本里，这次只把累计错次数 +1。
     不走 addWrong：后者有「同一场同题只计一次」的 sess.tally 去重（防选错即记 + 交卷扫描重复），
     而副本重练答错本身就是同一场里新发生的一次错，必须让用户看到次数涨。 */
  function addWrongRepeat(q) {
    var w = db.wrong[q.key];
    if (!w) return addWrong(q);   /* 兜底：记录被外部清掉时仍按正常错题落账 */
    var now = Date.now();
    if (db.spot && db.spot[q.key]) { db.spot[q.key].pass = 0; db.spot[q.key].last = now; }
    w.cnt = (w.cnt || 1) + 1;
    w.last = now;
    save();
    paintNav();
    return w.cnt;
  }
  /* v3.33.0 答对＝订正完成：题从「待订正」移出，档案 db.wrongDone 留一条记录
     （错几次、订正几次、什么时候订正的），错题本切到「已订正」就能回顾。
     以后再答错，addWrong 会自动把它从档案移回待订正、次数接着累加。
     同一场会话同一题只记一次订正（插队重练 + 交卷扫描会重复命中同一题）。 */
  function correctMark(q) {
    var now = Date.now();
    var w = db.wrong[q.key];
    /* 兜底：本场答错过（tally 有记录）但主记录不在、档案里也没有，
       直接把「错过并已订正」落进档案，别让这件事凭空消失 */
    if (!w) {
      if (sess && sess.tally && sess.tally[q.key] && QMAP[q.key] && !db.wrongDone[q.key]) {
        db.wrongDone[q.key] = { pid: q.pid, n: q.n, at: now, last: now, cnt: 1, fixAt: now, fixN: 1 };
        db.wrongFixed[q.key] = { c: 1, at: now, pid: q.pid, n: q.n };
        delete db.wrongGone[q.key];
        save();
        paintNav();
      }
      return;                                  /* 不在错题本：答对无事可做 */
    }
    if (sess && sess.fixed && sess.fixed[q.key]) return;
    if (sess) { sess.fixed = sess.fixed || {}; sess.fixed[q.key] = 1; }
    var old = db.wrongDone[q.key];
    var cnt = w.cnt || 1;
    db.wrongDone[q.key] = {
      pid: w.pid || q.pid, n: w.n || q.n,
      at: w.at || now, last: w.last || now,
      cnt: Math.max(cnt, old ? (old.cnt || 0) : 0),
      fixAt: now,
      fixN: (old ? (old.fixN || 0) : 0) + (w.fixN || 0) + 1
    };
    /* 底账（兼容旧统计与备份合并）：c 记「累计错几次」，不是把每轮次数相加，避免重复统计 */
    db.wrongFixed[q.key] = { c: db.wrongDone[q.key].cnt, at: now, pid: q.pid, n: q.n };
    delete db.wrong[q.key];                    /* 关键：移出待订正 */
    delete db.wrongGone[q.key];
    save();
    paintNav();                                /* 顶栏「错题本(N)」跟着 -1 */
  }
  /* v3.33.0 老数据迁移：v3.32.0 里答对的题留在 db.wrong（只记了 wrongFixed 底账），
     按新规则它们属于「已订正」。加载时统一挪进档案，用户打开就能看到干净的待订正列表。
     addWrong 回退旧题时会删掉 wrongFixed，所以「wrong 与 wrongFixed 同时存在」只可能是旧数据。 */
  function migrateWrongDone() {
    var moved = 0;
    Object.keys(db.wrong).forEach(function (k) {
      var w = db.wrong[k], f = db.wrongFixed[k];
      if (!w || !f || !QMAP[k]) return;
      /* 订正之后又答错过（last 晚于订正时间）：这题还在待订正里，不能归档。
         它的累计次数已经落在 cnt 里，底账单独留着会让两处统计重复，顺手删掉。 */
      if ((w.last || 0) > (f.at || 0)) { delete db.wrongFixed[k]; return; }
      db.wrongDone[k] = {
        pid: w.pid, n: w.n, at: w.at || f.at || Date.now(), last: w.last || f.at || Date.now(),
        cnt: Math.max(w.cnt || 1, f.c || 1), fixAt: f.at || w.lastFix || Date.now(),
        fixN: Math.max(1, w.fixN || 0)
      };
      delete db.wrong[k];
      moved++;
    });
    if (moved) save();
    return moved;
  }
  /* 同一题既在待订正又在已订正档案里（备份合并、或旧版本异常留下的）：以「待订正」为准，
     删掉档案那一份——题还没掌握，不该同时显示为已订正。底账一并删除，避免迁移又把它归档回去。 */
  function dedupeWrong() {
    var n = 0;
    Object.keys(db.wrongDone || {}).forEach(function (k) {
      if (!db.wrong[k]) return;
      delete db.wrongDone[k];
      delete db.wrongFixed[k];
      n++;
    });
    if (n) save();
    return n;
  }
  /* 顺序：去重 → 迁移旧数据（答对过的题归档）→ 自愈（补真正丢失的孤儿记录）。
     迁移必须在自愈前面，否则 healWrong 刚补回来的记录会被 migrateWrongDone 立刻归档，白跑一趟。 */
  dedupeWrong();
  migrateWrongDone();
  healWrong();

  /* ---------------- spot 待抽查池（v3.24.0） ----------------
     目的：不只「答错」才重练——答得慢、难题答对，同样说明掌握不牢，
     自动进「待抽查」池，之后随机抽出来再考；答得又快又对才出池。
     db.spot[key] = {pid, n, at:首次进入, last:最近触发, r:{slow:N, hard:N, wrong:N}, pass:连续快且对次数}
     出池：连续 SPOT_CFG.passNeed 次「答对且用时 ≤ quickMs」自动移出并 toast。
     配置外置；测试可经 window.__SPOT_CFG 临时改阈值。 */
  var SPOT_CFG = {
    slowMs: 15000,     /* 答题超过 15 秒：答对也进抽查——靠现场推导不算记住 */
    hardStemLen: 90,   /* 题干 ≥90 字算难题：信息量大、容易漏条件 */
    quickMs: 8000,     /* 8 秒内答对算「快且对」＝真的记住了 */
    passNeed: 2,       /* 连续 2 次快且对，自动出池 */
    drawN: 20          /* 每次抽查随机抽的题数 */
  };
  window.__SPOT_CFG = SPOT_CFG;   /* 测试/控制台可调：改完立即生效 */
  /* 难题判定：多选（全库正确率 64.7%，唯一低于 70% 的题型）或长题干 */
  function isHardQ(q) {
    return q.t === 'multi' || (q.q && q.q.length >= SPOT_CFG.hardStemLen);
  }
  /* 当前题累计用时：切题时 rebuildQuestion 把上一段累进 timeAcc，判定时再加当前段 */
  function spotTimeOf(q) {
    var acc = (sess && sess.timeAcc && sess.timeAcc[q.key]) || 0;
    if (sess && sess.qStartAt && sess.curKey === q.key) acc += Date.now() - sess.qStartAt;
    return acc;
  }
  /* 进池/刷新：reason 'slow' | 'hard' | 'wrong'；返回是否首次进池 */
  function spotMark(q, reason) {
    var s = db.spot[q.key], isNew = !s;
    if (!s) s = db.spot[q.key] = { pid: q.pid, n: q.n, at: Date.now(), r: {}, pass: 0 };
    s.r[reason] = (s.r[reason] || 0) + 1;
    s.last = Date.now();
    s.pass = 0;                /* 触发即清零：要重新攒「连续快且对」 */
    save(); paintNav();
    return isNew;
  }
  /* 快且对：只有已在池里的题才计数，攒够自动出池 */
  function spotPass(q) {
    var s = db.spot[q.key];
    if (!s) return;
    s.pass = (s.pass || 0) + 1;
    if (s.pass >= SPOT_CFG.passNeed) {
      delete db.spot[q.key];
      toast('✓ 连续 ' + SPOT_CFG.passNeed + ' 次又快又对，「' + gidFull(q) + '」已移出待抽查');
    }
    save(); paintNav();
  }
  /* 答对时的抽查判定。mode 'practice' 有逐题计时（慢答判定）；'exam' 只按难题判定。
     同一场会话同一题只判一次：即时判分 + 交卷扫描会重复命中同一 key。 */
  function spotOnCorrect(q, mode) {
    if (sess) {
      sess.spotSeen = sess.spotSeen || {};
      if (sess.spotSeen[q.key]) return;
      sess.spotSeen[q.key] = 1;
    }
    var dt = spotTimeOf(q);
    if (mode === 'practice' && dt > SPOT_CFG.slowMs) {
      if (spotMark(q, 'slow')) toast('⏱ 本题用时 ' + Math.round(dt / 1000) +
        ' 秒，已加入「待抽查」——下次抽查再考你');
      return;
    }
    if (isHardQ(q)) {
      if (spotMark(q, 'hard')) toast('🧩 ' + (q.t === 'multi' ? '多选难题' : '长题干难题') +
        '已加入「待抽查」');
      return;
    }
    spotPass(q);   /* 不慢也不难：池内题攒出池进度，池外题无事发生 */
  }

  /* ---------------- notes ----------------
     逐题笔记：key 与错题本/收藏同一套（T#n），所以不论是整套、题型模块、
     错题重练、收藏重练、全库随机还是模拟考试，做到同一道题都能看到同一份笔记。
     结构：{'T#n': {pid, n, t:'整题笔记', o:{'A':'该选项的一句备注'}, at, up}} */
  function noteOf(q) {
    var n = db.notes[q.key];
    return (n && n.t) ? n : null;
  }
  /* 选项备注：{'A':'…'}，按选项字母存 */
  function optNotesOf(q) {
    var n = db.notes[q.key];
    return (n && n.o) ? n.o : {};
  }
  function optNoteOf(q, L) {
    var o = optNotesOf(q);
    return o[L] || '';
  }
  /* 有整题笔记或任意选项备注，都算「这道题写过笔记」 */
  function noteHasContent(n) {
    if (!n) return false;
    if (n.t) return true;
    return !!(n.o && Object.keys(n.o).length);
  }
  /* v3.18.0 原卷笔记兜底：W 卷（错题强化卷）的题是 T/S 卷的副本，笔记存在原卷 key 下
     （T#14、S#270）。本卷没笔记时按 q.from 回查原卷，只读展示 + 一键导入，
     解决「同考点巩固的题笔记本里明明写过，进 W 卷看却是空的」。 */
  function srcNoteOf(q) {
    if (!q || !q.from) return null;
    if (db.notes[q.key]) return null;          /* 本卷已有笔记（哪怕是空壳）就不冒充 */
    var n = db.notes[q.from];
    return (n && n.t) ? n : null;
  }
  function noteCount() {
    return Object.keys(db.notes).filter(function (k) { return noteHasContent(db.notes[k]); }).length;
  }
  /* 空文本等于删除笔记；返回 true 表示有内容落库 */
  function setNote(q, text) {
    var t = String(text == null ? '' : text).replace(/\s+$/, '');
    var old = db.notes[q.key];
    if (!t.trim()) {
      if (!old) return false;
      /* 只清整题笔记，选项备注保留；两者都空才删除整条 */
      delete old.t;
      old.up = Date.now();
      if (!noteHasContent(old)) { delete db.notes[q.key]; save(); return false; }
      db.notes[q.key] = old; save();
      return false;
    }
    if (old && old.t === t) return true;   /* 内容没变：不重复写盘（翻题时每次都会 flush） */
    var rec = old || { pid: q.pid, n: q.n, at: Date.now() };
    rec.pid = q.pid; rec.n = q.n; rec.t = t; rec.up = Date.now();
    if (!rec.at) rec.at = rec.up;
    db.notes[q.key] = rec;
    save();
    return true;
  }
  /* 选项备注：空文本＝删掉该选项的备注 */
  function setOptNote(q, L, text) {
    var t = String(text == null ? '' : text).replace(/\s+$/, '');
    var rec = db.notes[q.key];
    if (!t.trim()) {
      if (!rec || !rec.o || !rec.o[L]) return false;
      delete rec.o[L];
      if (!Object.keys(rec.o).length) delete rec.o;
      rec.up = Date.now();
      if (!noteHasContent(rec)) { delete db.notes[q.key]; save(); return false; }
      db.notes[q.key] = rec; save();
      return false;
    }
    rec = rec || { pid: q.pid, n: q.n, at: Date.now() };
    rec.pid = q.pid; rec.n = q.n;
    rec.o = rec.o || {};
    if (rec.o[L] === t) return true;
    rec.o[L] = t;
    rec.up = Date.now();
    if (!rec.at) rec.at = rec.up;
    db.notes[q.key] = rec;
    save();
    return true;
  }

  /* 某次练习记录中答错的题（key 数组）；基于答题快照与当前答案计算 */
  function wrongKeysOf(h) {
    if (!h || !h.snap) return [];
    var out = [];
    Object.keys(h.snap).forEach(function (k) {
      var q = QMAP[k];
      var c = q ? correctOf(q) : null;
      if (c && h.snap[k] !== c) out.push(k);
    });
    return out;
  }

  /* ---------------- timer ---------------- */
  function tick() {
    if (route !== 'quiz' || !sess) return;
    var t = document.getElementById('timerText');
    if (!t) return;
    var exam = sess.mode === 'exam';
    var sec = exam ? remainingSec() : (Date.now() - sess.startAt) / 1000;
    t.textContent = fmtClock(sec);
    var box = document.getElementById('timer');
    if (box) box.classList.toggle('warn', exam && sec <= 300);
    if (exam && sess.deadline && sec <= 0 && !sess.done) {
      sess.done = true;
      evaluateAndFinish(true);
    }
  }

  /* ---------------- render root ---------------- */
  function render() {
    var node;
    if (route === 'home') node = viewHome();
    else if (route === 'quiz') node = viewQuiz();
    else if (route === 'result') node = viewResult();
    else if (route === 'wrong') node = viewList('wrong');
    else if (route === 'fav') node = viewList('fav');
    else if (route === 'spot') node = viewSpot();
    else if (route === 'notes') node = viewNotes();
    else if (route === 'review') node = viewReview();
    else if (route === 'history') node = viewHistory();
    else if (route === 'stats') node = viewStats();
    else if (route === 'paper') node = viewPaper();
    else node = viewKey();

    app.innerHTML = '';
    app.appendChild(node);
    window.scrollTo(0, 0);
    paintNav();
    clearInterval(tickTimer);
    if (route === 'quiz') {
      tickTimer = setInterval(tick, 1000);
      tick();
    }
  }

  function paintNav() {
    $all('.top-link').forEach(function (b) {
      var nav = b.getAttribute('data-nav');
      b.classList.toggle('active', nav === route || (route === 'result' && nav === 'home') || (route === 'review' && nav === 'wrong'));
    });
    var wc = Object.keys(db.wrong).length;
    document.getElementById('navWrong').textContent = wc ? '(' + wc + ')' : '';
    var sc = Object.keys(db.spot || {}).length;
    var sn = document.getElementById('navSpot');
    if (sn) sn.textContent = sc ? '(' + sc + ')' : '';
    var nc = noteCount();
    var nn = document.getElementById('navNotes');
    if (nn) nn.textContent = nc ? '(' + nc + ')' : '';
  }

  /* ---------------- home ---------------- */
  /* 单卷概览：已答 / 最高分 / 分题型进度 / 可继续的会话 */
  function paperStats(p) {
    var s = db.papers[p.id] ? pstate(p.id) : null;
    var byType = {
      single: { done: 0, total: 0 },
      multi: { done: 0, total: 0 },
      judge: { done: 0, total: 0 }
    };
    p.questions.forEach(function (q) {
      byType[q.t].total++;
      if (s && s.answers[q.key]) byType[q.t].done++;
    });
    var done = s ? Object.keys(s.answers).filter(function (k) { return k.indexOf('@r') < 0; }).length : 0;
    /* 本卷最高分：按百分制取历史最高。旧代码写死 total===100，
       而整套卷题量很大，条件永不成立 —— 徽标一直没显示过，这里一并修掉 */
    var best = null, bestPct = -1;
    db.history.forEach(function (h) {
      if (h.pid !== p.id || (h.mod && h.mod !== 'all')) return;
      var tot = h.total || p.questions.length || 1;
      if (!tot) return;
      var pct = h.score / tot;
      if (pct > bestPct) { bestPct = pct; best = Math.round(pct * 100); }
    });
    var recent = null, recentMod = null;
    if (s && s.sessions) {
      Object.keys(s.sessions).forEach(function (mod) {
        var ms = s.sessions[mod];
        if (!ms || ms.done || !ms.order) return;
        if (!moduleAnswered(p.id, mod)) return;
        if (!recent || (ms.at || 0) > (recent.at || 0)) { recent = ms; recentMod = mod; }
      });
    }
    return {
      p: p, done: done, total: p.questions.length, best: best,
      byType: byType, recent: recent, recentMod: recentMod
    };
  }

  /* v3.9.2 清空前自动备份：页内回滚点（可一键反悔）+ 备份文件下载 */
  function makeClearUndo(p) {
    var st = pstate(p.id);
    db.clearUndo = {
      pid: p.id, title: p.title, at: Date.now(),
      answered: Object.keys(st.answers).length,
      state: JSON.parse(JSON.stringify(st))   /* 深拷贝整卷状态：答案 / 标记 / 各模块会话进度 */
    };
  }
  function restoreClearUndo() {
    var u = db.clearUndo;
    if (!u || !u.pid) return;
    showModal('恢复清空前的作答？',
      '将把「' + u.title + '」恢复到清空前的状态（已答 ' + (u.answered || 0) + ' 题）。注意：清空之后新做的作答会被覆盖。',
      '恢复', function () {
        db.papers[u.pid] = u.state;
        delete db.clearUndo;
        save(); render();
        toast('已恢复清空前的作答（' + (u.answered || 0) + ' 题）');
      }, '取消');
  }
  function discardClearUndo() {
    showModal('丢弃回滚点？', '丢弃后「' + (db.clearUndo ? db.clearUndo.title : '') + '」清空前的作答将无法再恢复。想留一份到电脑的话，先点「备份到本地」再丢弃。',
      '丢弃', function () {
        delete db.clearUndo;
        save(); render();
        toast('已丢弃回滚点');
      }, '取消');
  }
  /* 回滚条上的「备份到本地」：把清空前的那份状态导成 JSON 文件（唯一手动下载点） */
  function exportClearUndo() {
    var u = db.clearUndo;
    if (!u || !u.pid) return;
    var snap = JSON.parse(JSON.stringify(db));
    snap.papers = snap.papers || {};
    snap.papers[u.pid] = u.state;   /* 用清空前的快照覆盖，导出的就是清空前的进度 */
    delete snap.clearUndo;
    var d = new Date();
    var stamp = d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '_' + pad2(d.getHours()) + pad2(d.getMinutes());
    downloadBlob(JSON.stringify({ backupVer: 2, deviceName: deviceName(), exportedAt: Date.now(), db: snap }, null, 2),
      'application/json', '清空前进度备份_' + stamp + '.json');
    toast('已把清空前的进度备份到本地（含全部错题、收藏、笔记）');
  }
  function buildClearUndo() {
    var u = db.clearUndo;
    if (!u || !u.pid) return null;
    var bar = el('div', 'clear-undo');
    var d = new Date(u.at);
    bar.appendChild(el('span', 'cu-text',
      '↩ 已清空「' + u.title + '」（此前已答 ' + (u.answered || 0) + ' 题，' +
      pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes()) + '），反悔可一键恢复'));
    var rb = el('button', 'btn btn-primary cu-btn', '恢复作答');
    rb.addEventListener('click', restoreClearUndo);
    bar.appendChild(rb);
    var eb = el('button', 'btn cu-btn', '备份到本地');
    eb.title = '把清空前的进度导出成 JSON 文件，可换设备恢复';
    eb.addEventListener('click', exportClearUndo);
    bar.appendChild(eb);
    var dbtn = el('button', 'btn cu-btn', '丢弃');
    dbtn.addEventListener('click', discardClearUndo);
    bar.appendChild(dbtn);
    return bar;
  }

  /* 整卷开始；已有作答时弹「继续做 / 清空并开始 / 取消」 */
  function startPaperAll(p, mode) {
    var st = pstate(p.id);
    if (Object.keys(st.answers).length === 0) {
      beginSession(p.id, 'all', mode, { fresh: true, random: false });
      return;
    }
    showModal('本卷已有作答记录', '可以「继续做」保留本卷已答接着做，或「清空并开始」清空本卷全部已答答案与标记后重新做（错题本、收藏、笔记、历史成绩保留）。',
      '清空并开始', function () {
        /* 二次确认：清空前在本浏览器保存回滚点，反悔可恢复（不下载文件） */
        showModal('确认清空并重新开始？',
          '清空前会把本卷当前的作答与进度保存在本浏览器里（一个可一键恢复的「回滚点」），' +
          '不会下载任何文件到电脑。然后才清空本卷全部已答答案与标记（错题本、收藏、笔记、历史成绩保留）。' +
          '清空后反悔了，回到首页点「恢复作答」即可原样还原。',
          '确认清空', function () {
            makeClearUndo(p);   /* 先拍快照（此时答案还未清） */
            clearPaperAnswers(p.id);
            beginSession(p.id, 'all', mode, { fresh: true, random: false });
            toast('已保存回滚点并清空，反悔可回首页恢复');
          }, '取消');
      }, '取消', null,
      { text: '继续做', onClick: function () {
          var ms = st.sessions.all;
          if (ms && ms.order && !ms.done) beginSession(p.id, 'all', mode, {});
          else beginSession(p.id, 'all', mode, { fresh: true, random: false });
        } });
  }

  /* 模拟考试：按初赛卷面 110 题（60 单选 / 10 多选 / 40 判断），限时 90 分钟，按 1/2/0.5 配分。
     不传 pid 时默认抽「最后比赛题库」，没有该卷再退回第一套。 */
  function mockPaper(pid) { return BY_ID[pid] || BY_ID.F || PAPERS[0]; }
  function newMockExam(pid) {
    var main = mockPaper(pid);
    var qs = pickMock(main.id);   /* 不裁字段：模拟考回顾也要能看到知识点、解析与依据 */
    beginSet(qs, '模拟考试（' + bankTitle(main.id) + ' · 110 题）', 'exam', false, true, 'mock',
      { limitSec: 90 * 60, weighted: true });
    toast('已从「' + bankTitle(main.id) + '」抽题：60 单选 + 10 多选 + 40 判断，限时 90 分钟');
  }
  function startMockExam(pid) {
    var main = mockPaper(pid);
    var t = db.temp;
    if (t && t.key === 'mock' && t.order && t.order.length && Object.keys(t.answers || {}).length) {
      showModal('模拟考试进行中', '上次模拟还有未交卷的作答（已答 ' + Object.keys(t.answers).length + ' 题）。可「继续做」接着考（计时按剩余时间），或「重新抽题」开始新的一次模拟。',
        '继续做', function () { resumeTemp(); }, '取消', null,
        { text: '重新抽题', onClick: function () { newMockExam(main.id); } });
      return;
    }
    newMockExam(main.id);
  }

  /* 自定义题库训练：题号/范围用「、」分隔，可指定从哪一套题库取题 */
  function startCustomSet(raw, pid) {
    pid = pid || PAPERS[0].id;
    var nos = parseCustomNos(raw, MAXN[pid] || 0);
    if (!nos.length) { toast('请输入有效题号，如：1-50、120、165'); return; }
    var idx = NMAP[pid] || {};
    var qs = nos.map(function (n) { return idx[n]; }).filter(Boolean);
    if (!qs.length) { toast(bankTitle(pid) + ' 没有这些题号'); return; }
    beginSet(qs, bankTitle(pid) + ' · 自定义（' + qs.length + ' 题）', 'practice', false, true, 'custom');
    toast('已组卷 ' + qs.length + ' 题，开始训练');
  }

  function makeMiniCard(icon, cls, title, sub, fn) {
    var c = el('div', 'mini-card');
    c.appendChild(el('div', 'ico ' + cls, icon));
    var box = el('div');
    box.appendChild(el('h4', null, title));
    box.appendChild(el('p', null, sub));
    c.appendChild(box);
    c.addEventListener('click', fn);
    return c;
  }

  /* 工具卡：四张。A 布局横排一行，B 布局竖排右栏 */
  function buildToolCards() {
    var wrap = el('div', 'tool-cards');
    wrap.appendChild(makeMiniCard('📕', 'warn', '错题重练', '待订正 ' + Object.keys(db.wrong).length + ' 道 · 已订正 ' + Object.keys(db.wrongDone || {}).length +
      ' 道 · 累计错 ' + (wrongSum() + fixedSum()) + ' 次', function () {
      route = 'wrong'; render();
    }));
    wrap.appendChild(makeMiniCard('⭐', 'ok', '我的收藏', '已收藏 ' + Object.keys(db.fav).length + ' 道题', function () {
      route = 'fav'; render();
    }));
    wrap.appendChild(makeMiniCard('📝', '', '我的笔记', '已记 ' + noteCount() + ' 道题', function () {
      route = 'notes'; render();
    }));
    wrap.appendChild(makeMiniCard('📊', 'ok', '正确率统计', '按题型 / 知识点看正确率', function () {
      route = 'stats'; render();
    }));
    wrap.appendChild(makeMiniCard('🗂️', '', '学习记录', '已保存 ' + db.history.length + ' 次作答', function () {
      route = 'history'; render();
    }));
    return wrap;
  }

  function buildKpis() {
    var kpis = el('div', 'kpis');
    var answered = 0;
    PAPERS.forEach(function (p) {
      var s = db.papers[p.id];
      if (s) answered += Object.keys(s.answers).filter(function (k) { return k.indexOf('@r') < 0; }).length;
    });
    var avg = null;
    if (db.history.length) {
      var sum = 0, cnt = 0;
      db.history.forEach(function (h) { sum += h.score / (h.total || 100) * 100; cnt++; });
      avg = Math.round(sum / cnt);
    }
    [['题库总量', PAPERS.length + ' 套 · ' + ALL.length + ' 题'], ['累计作答', answered + ' 题'],
     ['历史平均分', avg === null ? '—' : avg],
     ['错题数量', '待订正 ' + Object.keys(db.wrong).length + ' 题 / 已订正 ' + Object.keys(db.wrongDone || {}).length +
       ' 题 / 共错 ' + (wrongSum() + fixedSum()) + ' 次']].forEach(function (x) {
      var k = cloneTpl('tpl-kpi');
      $('span', k).textContent = x[0];
      $('b', k).textContent = x[1];
      kpis.appendChild(k);
    });
    return kpis;
  }

  /* 新版主操作卡：题量分布 / 按题型进度 / 竖排主按钮 */
  function buildMainCard(p) {
    var st = paperStats(p);
    var card = el('article', 'main-card');

    var left = el('div', 'mc-left');
    left.appendChild(el('h3', null, p.id === 'T' ? '官方题库' : p.title));
    /* 每套卷的副标题分开写，避免新增卷落到兜底文案上 */
    var META = {
      T: '官方题库 · 含知识点与解析',
      F: '最终赛题 · 纯答案核对',
      G: '完整题库 · 含五选项与解析'
    };
    left.appendChild(el('p', 'mc-meta', st.total + ' 题 · ' + (META[p.id] || '自编题库 · 每题带解析')));
    var chips = el('div', 'mc-types');
    [['single', '单选'], ['multi', '多选'], ['judge', '判断']].forEach(function (t) {
      var c = el('span', 'mc-chip');
      c.appendChild(el('b', null, String(st.byType[t[0]].total)));
      c.appendChild(el('i', null, t[1]));
      chips.appendChild(c);
    });
    left.appendChild(chips);

    var mid = el('div', 'mc-mid');
    var midHead = el('p', 'mc-label', '按题型进度');
    midHead.appendChild(el('span', 'mc-pct', st.done + ' / ' + st.total));
    mid.appendChild(midHead);
    ['single', 'multi', 'judge'].forEach(function (t) {
      var bt = st.byType[t];
      if (!bt.total) return;
      var row = el('div', 'pbar-row');
      row.appendChild(el('span', 'pbar-name', typeName(t)));
      var track = el('span', 'pbar-track');
      var fill = el('i');
      fill.style.width = (bt.total ? Math.round(bt.done / bt.total * 100) : 0) + '%';
      track.appendChild(fill);
      row.appendChild(track);
      row.appendChild(el('span', 'pbar-num', bt.done + '/' + bt.total));
      mid.appendChild(row);
    });

    var right = el('div', 'mc-right');
    var bExam = el('button', 'btn btn-primary', '开始考试');
    bExam.setAttribute('data-act', 'card-exam');
    bExam.addEventListener('click', function () { startPaperAll(p, 'exam'); });
    right.appendChild(bExam);
    var bPrac = el('button', 'btn', '练习模式');
    bPrac.setAttribute('data-act', 'card-practice');
    bPrac.addEventListener('click', function () { startPaperAll(p, 'practice'); });
    right.appendChild(bPrac);
    var bMock = el('button', 'btn', '模拟考试');
    bMock.title = '从本套题库抽 110 题（60 单选 + 10 多选 + 40 判断），限时 90 分钟，按 1/2/0.5 配分';
    bMock.setAttribute('data-act', 'card-mock');
    bMock.addEventListener('click', function () { startMockExam(p.id); });
    right.appendChild(bMock);

    card.appendChild(left);
    card.appendChild(mid);
    card.appendChild(right);

    var foot = el('div', 'mc-foot');
    if (st.best !== null) foot.appendChild(el('span', 'mc-best', '最高分 ' + st.best));
    var rnd = el('button', 'btn btn-sm btn-ghost', p.id === 'T' ? '🎲 全库随机' : '🎲 本卷随机');
    rnd.setAttribute('data-act', 'random-exam');
    rnd.addEventListener('click', function () { startRandomExam(p.id); });
    foot.appendChild(rnd);
    if (st.recent) {
      var r = el('button', 'btn btn-sm btn-ghost mc-resume',
        '⏵ 继续：' + modLabel(st.recentMod) + ' · ' + (st.recent.mode === 'practice' ? '练习' : '考试') +
        ' · ' + (st.recent.random ? '随机' : '顺序') + ' · ' + moduleAnswered(p.id, st.recentMod) + '/' + (st.recent.total || 0));
      r.addEventListener('click', function () { beginSession(p.id, st.recentMod, st.recent.mode || 'exam', {}); });
      foot.appendChild(r);
    }
    var mods = el('button', 'btn btn-sm btn-ghost', '按题型练习 →');
    mods.setAttribute('data-act', 'card-modules');
    mods.addEventListener('click', function () { openPaper(p.id, pick.mode); });
    foot.appendChild(mods);
    card.appendChild(foot);

    return card;
  }

  function buildCustomBox() {
    var box = el('div', 'panel custom-panel compact');
    var head = el('div', 'cp-head');
    head.appendChild(el('h3', null, '自定义组卷'));
    head.appendChild(el('span', 'cp-sub', '题号或范围，用「、」分隔'));
    box.appendChild(head);
    var row = el('div', 'custom-row');
    var sel = el('select', 'custom-paper');
    sel.id = 'customPaper';
    sel.title = '从哪一套题库取题';
    PAPERS.forEach(function (p) {
      var op = document.createElement('option');
      op.value = p.id;
      op.textContent = p.title;
      sel.appendChild(op);
    });
    row.appendChild(sel);
    var inp = el('input');
    inp.id = 'customNos';
    inp.spellcheck = false;
    inp.placeholder = '例如：1-50、120、165';
    row.appendChild(inp);
    var btn = el('button', 'btn btn-primary', '开始训练');
    btn.setAttribute('data-act', 'custom-start');
    btn.addEventListener('click', function () { startCustomSet(inp.value, sel.value); });
    row.appendChild(btn);
    box.appendChild(row);
    inp.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); startCustomSet(inp.value, sel.value); }
    });
    /* 提示文案跟着所选题库走：两套题库的题号段不同，写死会误导 */
    var desc = el('p', 'desc', '');
    function paintDesc() {
      var p = BY_ID[sel.value];
      if (!p) { desc.textContent = ''; return; }
      var lo = { single: 0, multi: 0, judge: 0 }, hi = { single: 0, multi: 0, judge: 0 };
      p.questions.forEach(function (q) {
        if (!lo[q.t]) lo[q.t] = q.n;
        hi[q.t] = q.n;
      });
      var seg = ['single', 'multi', 'judge'].filter(function (t) { return hi[t]; })
        .map(function (t) { return typeName(t) + ' ' + lo[t] + '-' + hi[t]; }).join('、');
      desc.textContent = p.title + '：' + seg + '，无效题号自动忽略。';
    }
    sel.addEventListener('change', paintDesc);
    paintDesc();
    box.appendChild(desc);
    return box;
  }

  /* 断点续做条（全库随机 / 自定义 / 模拟考中断的练习）
     v3.11.4：不再要求「已答 > 0」——只写了笔记、只翻了题的断点也要能续上，
     否则刷新后回来只能重开，笔记虽然还在但题都找不到（用户实际踩到过）。 */
  function buildTempResume() {
    if (!(db.temp && db.temp.order && db.temp.order.length)) return null;
    var doneN = Object.keys(db.temp.answers || {}).length;
    var atN = Math.min((db.temp.idx || 0) + 1, db.temp.order.length);
    var tr = el('button', 'btn temp-resume', '⏵ 继续：' + db.temp.title +
      ' · 第 ' + atN + '/' + db.temp.order.length + ' 题 · 已答 ' + doneN + ' 题');
    tr.addEventListener('click', function () { resumeTemp(); });
    return tr;
  }

  function paintLayoutBtn(node) {
    var b = $('[data-act="layout-cycle"]', node);
    if (!b) return;
    b.textContent = '布局：' + LAYOUT_NAME[layout()];
    b.title = LAYOUT_DESC[layout()] + '（点击切换）';
    b.addEventListener('click', cycleLayout);
  }

  function viewHome() {
    applyLayoutAttr();
    return viewHome2();
  }

  /* ---------- 新版布局（A 单列 / B 双栏，共用 DOM，靠 CSS 分流） ---------- */
  function viewHome2() {
    var node = cloneTpl('tpl-home2');
    var L = layout();

    var nums = $('#h2Nums', node);
    /* 首页顶部是「全系统总量」，两套题库要合起来算，不能只报第一套 */
    var sumType = { single: 0, multi: 0, judge: 0 };
    PAPERS.forEach(function (pp) {
      var pst = paperStats(pp);
      sumType.single += pst.byType.single.total;
      sumType.multi += pst.byType.multi.total;
      sumType.judge += pst.byType.judge.total;
    });
    [['总题量', ALL.length], ['单选', sumType.single], ['多选', sumType.multi], ['判断', sumType.judge]]
      .forEach(function (x) {
        var d = el('div', 'h2-num');
        d.appendChild(el('b', null, String(x[1])));
        d.appendChild(el('span', null, x[0]));
        nums.appendChild(d);
      });

    var note = $('#h2Note', node);
    var paperDesc = PAPERS.map(function (pp) {
      return (pp.id === 'T' ? '官方题库' : pp.title) + ' ' + pp.questions.length + ' 题';
    }).join(' · ');
    note.appendChild(el('span', 'h2-note-text',
      '共 ' + ALL.length + ' 题，分 ' + PAPERS.length + ' 套：' + paperDesc +
      '。模拟考试从所选题库抽 110 题；答案以题库原文为准，如有更正可在「答案管理」粘贴覆盖。'));
    var more = el('button', 'h2-note-more', '说明');
    more.addEventListener('click', function () {
      showModal('题库说明',
        PAPERS.map(function (pp) {
          var pst = paperStats(pp);
          return '【' + (pp.id === 'T' ? '官方题库' : pp.title) + '】' + pp.questions.length +
            ' 题（单选 ' + pst.byType.single.total + ' / 多选 ' + pst.byType.multi.total +
            ' / 判断 ' + pst.byType.judge.total + '）' +
            (pp.id === 'T' ? '，含知识点与解析' : (pp.id === 'G' ? '，完整五选项版，每题带解析' : '，答案以表格原文为准')) + '。';
        }).join('') +
        PAPERS.length + ' 套题库各自独立计进度、错题与成绩；模拟考试按你点的那套卷抽题（60 单选 + 10 多选 + 40 判断，限时 90 分钟）。' +
        '练习支持整套练习 / 考试、按题型专项练、随机抽题；答错自动进错题本，慢答或难题答对进待抽查池。' +
        '若发现答案有误，可在「答案管理」中粘贴覆盖，所有成绩与错题会按新答案重算。',
        '知道了', null);
    });
    note.appendChild(more);

    var grid = $('#h2Grid', node);
    var tools = buildToolCards();
    var custom = buildCustomBox();

    if (L === 'b') {
      var colL = el('div', 'h2-col h2-col-l');
      var colR = el('div', 'h2-col h2-col-r');
      /* 一套题库一张卡，两套题库并排（B 布局左列竖排） */
      PAPERS.forEach(function (pp) { colL.appendChild(buildMainCard(pp)); });
      var cuB = buildClearUndo();
      if (cuB) colL.appendChild(cuB);
      var trB = buildTempResume();
      if (trB) colL.appendChild(trB);
      colL.appendChild(buildKpis());
      colR.appendChild(el('h3', 'h2-side-title', '工具与自定义'));
      colR.appendChild(tools);
      colR.appendChild(custom);
      grid.appendChild(colL);
      grid.appendChild(colR);
    } else {
      var s1 = el('div', 'section-title');
      s1.appendChild(el('h2', null, '开始训练'));
      s1.appendChild(el('span', null, '整套训练 / 考试做完全部题，也可按题型专项练'));
      grid.appendChild(s1);
      PAPERS.forEach(function (pp) { grid.appendChild(buildMainCard(pp)); });
      var cuA = buildClearUndo();
      if (cuA) grid.appendChild(cuA);
      var trA = buildTempResume();
      if (trA) grid.appendChild(trA);

      var s2 = el('div', 'section-title');
      s2.appendChild(el('h2', null, '专项与工具'));
      s2.appendChild(el('span', null, '错题、收藏、统计与学习记录'));
      grid.appendChild(s2);
      grid.appendChild(tools);

      var s3 = el('div', 'section-title');
      s3.appendChild(el('h2', null, '自定义题库训练'));
      s3.appendChild(el('span', null, '输入题号或范围，只练你想练的题'));
      grid.appendChild(s3);
      grid.appendChild(custom);

      var s4 = el('div', 'section-title');
      s4.appendChild(el('h2', null, '学习概况'));
      var sw = el('span', null, '数据保存在本机浏览器 · ');
      var lk = el('a', null, '查看学习记录 →');
      lk.href = 'javascript:;';
      lk.addEventListener('click', function () { route = 'history'; render(); });
      sw.appendChild(lk);
      s4.appendChild(sw);
      grid.appendChild(s4);
      grid.appendChild(buildKpis());
    }

    paintLayoutBtn(node);
    return node;
  }

  /* 解析自定义题号输入："1-50、120、850-860" → 去重排序后的全局题号数组 */
  function parseCustomNos(raw, maxN) {
    var out = {};
    String(raw || '').split(/[、，,;；\s]+/).forEach(function (t) {
      t = t.trim().replace(/^[#＃]/, '');
      if (!t) return;
      var m = t.match(/^(\d+)(?:[-~～—]\s*(\d+))?$/);
      if (!m) return;
      var a = parseInt(m[1], 10), b = m[2] ? parseInt(m[2], 10) : a;
      if (b < a) { var x = a; a = b; b = x; }
      if (a < 1) a = 1;
      if (b > maxN) b = maxN;
      for (var n = a; n <= b; n++) out[n] = true;
    });
    return Object.keys(out).map(Number).sort(function (x, y) { return x - y; });
  }

  /* 模拟考试抽题：还原初赛卷面 60 单选 + 10 多选 + 40 判断 = 110 题。
     pid 指定抽哪一套：该卷优先抽满，题量不够才从其他卷补，卷面题量恒定。 */
  var MOCK_PLAN = [
    { t: 'single', n: 60 },
    { t: 'multi', n: 10 },
    { t: 'judge', n: 40 }
  ];
  function pickMock(pid) {
    var main = mockPaper(pid);
    var byPub = { single: [], multi: [], judge: [] };
    var byExt = { single: [], multi: [], judge: [] };
    main.questions.forEach(function (q) { byPub[q.t].push(q); });
    PAPERS.forEach(function (p) {
      if (p.id === main.id) return;
      p.questions.forEach(function (q) { byExt[q.t].push(q); });
    });
    TYPES.forEach(function (t) { shuffle(byPub[t]); shuffle(byExt[t]); });
    var out = [];
    MOCK_PLAN.forEach(function (plan) {
      var need = plan.n;
      var a = byPub[plan.t].splice(0, Math.min(need, byPub[plan.t].length));
      need -= a.length;
      var b = need > 0 ? byExt[plan.t].splice(0, Math.min(need, byExt[plan.t].length)) : [];
      out = out.concat(a, b);
    });
    return out;
  }

  function startRandomExam(pid) {
    pid = pid || PAPERS[0].id;
    var t = db.temp;
    if (t && t.key === 'random' && t.order && t.order.length && Object.keys(t.answers || {}).length) {
      showModal('上次随机练习未完成', '检测到中断的随机练习（已答 ' + Object.keys(t.answers).length + ' 题）。可「继续做」接着练，或「重新抽题」重新开始。',
        '继续做', function () { resumeTemp(); }, '取消', null,
        { text: '重新抽题', onClick: function () { newRandom(pid); } });
      return;
    }
    newRandom(pid);
  }

  /* 全库随机：只随机本卷（官方卷语义不变） */
  function newRandom(pid) {
    pid = pid || PAPERS[0].id;
    var pool = (BY_ID[pid] ? BY_ID[pid].questions : ALL).slice();
    var picks = shuffle(pool).map(function (q) {
      return { pid: q.pid, n: q.n, key: q.key, t: q.t, q: q.q, o: q.o, kp: q.kp, an: q.an, src: q.src };
    });
    beginSet(picks, bankTitle(pid) + ' · 随机练习（' + pool.length + ' 题）', 'practice', false, true, 'random');
  }

  /* ---------------- paper modules ---------------- */
  function viewPaper() {
    var node = cloneTpl('tpl-paper');
    var p = BY_ID[pick.pid];
    var st = pstate(p.id);
    $('#paperTitle', node).textContent = p.title;
    function paintMode() {
      $all('#paperMode button', node).forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-mode') === pick.mode);
      });
    }
    $all('#paperMode button', node).forEach(function (b) {
      b.addEventListener('click', function () { pick.mode = b.getAttribute('data-mode'); paintMode(); });
    });
    paintMode();

    var list = $('#modList', node);
    [['single', '单选题'], ['multi', '多选题'], ['judge', '判断题'], ['all', '整套模拟']].forEach(function (m) {
      var mod = m[0], name = m[1];
      var qs = moduleQuestions(p, mod);
      var ms = st.sessions[mod] || null;
      var answered = moduleAnswered(p.id, mod);
      var card = cloneTpl('tpl-mod-card');
      $('.mod-name', card).textContent = name;
      $('.mod-count', card).textContent = qs.length + ' 题';
      $('.mod-bar i', card).style.width = (qs.length ? Math.round(answered / qs.length * 100) : 0) + '%';
      var running = !!(ms && !ms.done && ms.order && answered > 0);
      var meta = '已答 ' + answered + '/' + qs.length;
      if (ms && ms.done && ms.score != null) meta += ' · 上次 ' + ms.score + '/' + (ms.total || qs.length);
      else if (running) meta += ' · 进行中 · ' + (ms.random ? '随机' : '顺序');
      $('.mod-meta', card).textContent = meta;

      var primary = $('[data-act="mod-start"]', card);
      primary.textContent = running ? '继续' : (ms && ms.done ? '再做一次' : '开始');
      primary.addEventListener('click', function () {
        if (running) {
          beginSession(p.id, mod, pick.mode, {});
        } else if (ms && ms.done) {
          redoModule(p.id, mod, pick.mode, false);
        } else {
          beginSession(p.id, mod, pick.mode, { fresh: true, random: false });
        }
      });
      var redo = $('[data-act="mod-redo"]', card);
      redo.classList.toggle('hidden', !running);
      redo.addEventListener('click', function () {
        redoModule(p.id, mod, pick.mode, false);
      });
      list.appendChild(card);
    });

    $('[data-act="paper-back"]', node).addEventListener('click', function () { route = 'home'; render(); });
    return node;
  }

  /* ---------------- quiz view ---------------- */
  function viewQuiz() {
    var node = cloneTpl('tpl-quiz');
    $('#qTitle', node).textContent = sess.title;
    /* 临时题组（全库随机/错题重练等）没有卷别：默认整条隐藏跳转栏。
       错题本「全部题型」重练带 mixJump 且题型≥2 时保留，只留本次题组里存在的题型 */
    var typeSet = {};
    sess.qs.forEach(function (q) { typeSet[q.t] = 1; });
    var typeCount = Object.keys(typeSet).length;
    var mixJump = !sess.pid && !!sess.mixJump && typeCount > 1;
    if (!sess.pid) {
      var jb = $('.jump-bar', node);
      if (jb && !mixJump) jb.classList.add('hidden');
      if (jb && mixJump) {
        $all('.jt', jb).forEach(function (b) {
          var t = b.getAttribute('data-type');
          /* 「全部」始终留着（点了回第 1 题），只藏本次题组里没有的题型 */
          b.classList.toggle('hidden', t !== 'all' && !typeSet[t]);
        });
      }
    }
    $('#qModeTag', node).textContent = sess.mode === 'exam' ? '考试模式' : '练习模式';
    var btnOrder = $('#btnOrder', node);
    if (btnOrder) {
      btnOrder.textContent = sess.random ? '随机' : '顺序';
      btnOrder.classList.toggle('on', !!sess.random);
      btnOrder.title = sess.random ? '当前随机出题，点击改为顺序' : '当前按题号顺序，点击改为随机';
      btnOrder.addEventListener('click', function () { applyOrder(!sess.random); });
    }
    var btnOpt = $('#btnOpt', node);
    if (btnOpt) {
      btnOpt.textContent = sess.optShuffle ? '选项随机' : '选项顺序';
      btnOpt.classList.toggle('on', !!sess.optShuffle);
      btnOpt.title = sess.optShuffle
        ? '当前选项已打乱，点击恢复原顺序（判断题不打乱）'
        : '当前选项按原顺序，点击随机打乱（判断题不打乱）';
      btnOpt.addEventListener('click', function () { applyOptOrder(!sess.optShuffle); });
    }

    var opts = $('#qOpts', node);
    var pbars = $('#pbars', node);

    /* 按题型构建进度条（代替原来的题号格子） */
    /* v3.37.0 进度分母只算原题：插队副本不算进度、不参与交卷计分 */
    var typeTotals = { single: 0, multi: 0, judge: 0 };
    sess.qs.forEach(function (q) { if (!q.isRepeat) typeTotals[q.t]++; });
    ['single', 'multi', 'judge'].forEach(function (t) {
      if (!typeTotals[t]) return;
      var row = el('div', 'pbar-row');
      row.appendChild(el('span', 'pbar-name', typeName(t)));
      var track = el('span', 'pbar-track');
      var fill = el('i');
      fill.setAttribute('data-type', t);
      track.appendChild(fill);
      row.appendChild(track);
      var num = el('span', 'pbar-num', '0/' + typeTotals[t]);
      num.setAttribute('data-num', t);
      row.appendChild(num);
      pbars.appendChild(row);
    });

    /* ---------- 答题卡：题号格子，点格跳题 ---------- */
    /* 练习模式：答对绿 / 答错红 / 未答白；考试模式交卷前不判分，已答一律蓝（防剧透）。
       标记题琥珀色描边，当前题蓝色描边。 */
    var sheetGrid = $('#sheetGrid', node);
    var sheetChips = [];
    /* 题组里题型 >1 时，答题卡按题型插一条整行小标题，一眼看出三段 */
    /* v3.20.0 答错插队会往 sess.qs 里加题，格子与分段标题必须能整体重建 */
    var mixedSheet = ['single', 'multi', 'judge'].filter(function (t) { return typeTotals[t]; }).length > 1;
    function buildSheet() {
      /* 插题后题量变了：题型总数、分段标题、格子全部按最新 sess.qs 重算 */
      typeTotals = { single: 0, multi: 0, judge: 0 };
      sess.qs.forEach(function (q) { if (!q.isRepeat) typeTotals[q.t]++; });
      mixedSheet = ['single', 'multi', 'judge'].filter(function (t) { return typeTotals[t]; }).length > 1;
      sheetGrid.innerHTML = '';
      sheetChips.length = 0;
      sess.qs.forEach(function (q, i) {
        /* 多卷时非官方卷的格子带卷前缀（F#12），否则两卷 #1 在混排里分不清 */
        var chipTxt = (PAPERS.length > 1 && q.pid !== 'T') ? q.pid + '#' + q.n : String(q.n);
        if (mixedSheet && (i === 0 || sess.qs[i - 1].t !== q.t)) {
          /* 分隔元素不进 sheetChips，格子下标仍与 sess.qs 严格对齐 */
          var seg = el('div', 'sheet-seg', typeName(q.t) + ' ' + typeTotals[q.t]);
          seg.setAttribute('data-t', q.t);
          sheetGrid.appendChild(seg);
        }
        var chip = el('button', 'sheet-chip', chipTxt);
        chip.type = 'button';
        chip.title = gid(q) + ' ' + typeName(q.t) + (q.isRepeat ? '（错题重练）' : '');
        chip.addEventListener('click', function () {
          /* v3.20.0 不再捕获建卡时的下标：插队会让下标漂移；且重练实例与原题同 key，
             必须按对象身份定位才不会跳到原题位置 */
          var now = sess.qs.indexOf(q);
          if (now < 0 || sess.idx === now) return;
          sess.idx = now;
          persistPos();
          rebuildQuestion();
          window.scrollTo(0, 0);
          /* 手机端答题卡是抽屉，跳完就收起露出题目 */
          $('#sideCard', node).classList.remove('open');
        });
        sheetGrid.appendChild(chip);
        sheetChips.push(chip);
      });
    }
    buildSheet();
    if (sess.mode !== 'practice') {
      /* 考试模式交卷前看不到对错：图例里去掉「对/错」两项 */
      var lgOk = sheetGrid.parentNode.querySelector('.lg-ok');
      var lgBad = sheetGrid.parentNode.querySelector('.lg-bad');
      if (lgOk) lgOk.parentNode.removeChild(lgOk);
      if (lgBad) lgBad.parentNode.removeChild(lgBad);
    }

    function rebuildQuestion() {
      noteFlush();       /* 翻题前先把上一题的笔记落库，避免写了没保存就跳走 */
      optNoteFlush();    /* 选项备注同理 */
      var q = cur();
      /* v3.24.0 逐题计时（抽查判定用）：切到不同的题时，把上一题这段浏览/作答时间
         累计进 timeAcc，再给当前题起一段新表。同题重绘（清空重选等）不重置，继续累计。 */
      if (sess.curKey !== q.key) {
        var nowTk = Date.now();
        if (sess.curKey && sess.qStartAt) {
          sess.timeAcc = sess.timeAcc || {};
          sess.timeAcc[sess.curKey] = (sess.timeAcc[sess.curKey] || 0) + (nowTk - sess.qStartAt);
        }
        sess.curKey = q.key;
        sess.qStartAt = nowTk;
      }
      /* v3.37.0 副本有独立作答键（akey＝原 key@r序号），第一次翻到它天然是空的，
         不再需要清原题答案——原题的对错/分数/错题本记录全程不受副本影响 */
      // 分类切换栏：单卷会话高亮当前模块；混合题组会话高亮当前题的题型
      $all('.jt', node).forEach(function (b) {
        var t = b.getAttribute('data-type');
        b.classList.toggle('on', sess.pid ? t === sess.mod : t === q.t);
      });
      opts.innerHTML = '';
      /* v3.34.0 选项乱序：perm[显示位] = 原下标。data-letter 保持原字母（判分/备注都靠它），
         屏幕上的 A/B/C/D 按显示位重新编号——所以只看 DOM 顺序变，内部语义一点不动。 */
      var perm = optPermOf(q);
      perm.forEach(function (origI, dispI) {
        var L = letterAt(origI);        /* 内部字母：答案与选项备注都绑这个 */
        var tagL = letterAt(dispI);     /* 屏幕上看到的字母：跟着位置走 */
        var o = cloneTpl('tpl-option');
        o.setAttribute('data-letter', L);
        $('.letter', o).textContent = tagL;
        $('.txt', o).textContent = q.o[origI];
        o.addEventListener('click', function () { choose(origI); });
        /* 选项后的「✎」：给这个选项单独记一句（手机端由 CSS 隐藏，只展示已有内容） */
        var pen = el('button', 'opt-note-add', '✎');
        pen.type = 'button';
        pen.setAttribute('data-letter', L);
        pen.title = '给这个选项记一句';
        pen.addEventListener('click', function (e) {
          e.stopPropagation();   /* 不要触发选中该选项 */
          toggleOptNote(L);
        });
        o.appendChild(pen);
        opts.appendChild(o);
        /* 选项备注展示/编辑区（紧贴该选项下方） */
        var wrap = el('div', 'opt-note-wrap');
        wrap.setAttribute('data-letter', L);
        opts.appendChild(wrap);
      });
      $('#qNo', node).textContent = '第 ' + (sess.idx + 1) + ' / ' + sess.qs.length + ' 题';
      $('#qGid', node).textContent = gid(q);
      var gidEl = $('#qGid', node);
      if (gidEl) gidEl.classList.toggle('gid-s', q.pid !== 'T');   /* 预测题徽标换色，和官方题一眼区分 */
      $('#qType', node).textContent = typeName(q.t);
      $('#qType', node).className = typeTagClass(q.t);
      $('#qHint', node).textContent = q.t === 'multi' ? '（多选，全对才得分）' : '';
      $('#qStem', node).textContent = q.q;
      var fav = $('[data-act="fav"]', node);
      fav.textContent = db.fav[q.key] ? '★' : '☆';
      fav.classList.toggle('on', !!db.fav[q.key]);
      paintOptions();
      paintCard();
      paintFeedback();
      paintNote(false);   /* 换题：有笔记自动展开正文，没有则收起 */
      optEditing = null;
      paintOptNotes();    /* 换题：选项备注只展示已有内容 */
      tick();
    }

    /* ---------- 逐题笔记（写、改、自动保存） ---------- */
    var noteTimer = null;
    var noteKey = null;    /* 当前笔记框绑定的题 key，防止慢一拍的保存写串题 */
    var noteRevealed = {}; /* v3.10.3 点过「查看笔记」的题（未作答也看），本会话内保持可见 */

    function noteTime(t) {
      var d = new Date(t || Date.now());
      return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }

    /* open：true 强制打开编辑框；false/省略 按「有无笔记 + 是否已作答」决定展示 */
    function paintNote(open) {
      var q = cur(), n = noteOf(q);
      var box = $('#qNote', node), view = $('#noteView', node), ta = $('#noteText', node);
      var badge = $('#noteBadge', node), btn = $('#btnNoteToggle', node);
      var viewBtn = $('#btnNoteView', node);
      if (!box) return;
      /* 同一题重复重绘（如答错后回到原题）时保留正在编辑的内容，不要把用户刚打的字冲掉 */
      var sameEdit = (noteKey === q.key) && box.classList.contains('editing');
      noteKey = q.key;
      /* v3.10.3 防剧透：本题还没作答时，笔记正文不直接亮出来（答题时一眼看到笔记就没得思考了）；
         要看要点下方「查看笔记」主动点开。已作答的题维持自动展示。 */
      var answered = !!sess.answers[akey(q)];
      var reveal = answered || noteRevealed[q.key] || sameEdit || !!open;
      var oc = Object.keys(optNotesOf(q)).length;   /* 选项备注条数 */
      var sn = srcNoteOf(q);                        /* 原卷笔记（W 卷兜底） */
      view.innerHTML = '';
      if (n) {
        view.textContent = reveal ? n.t : '';
      } else if (sn) {
        /* 原卷笔记只读卡片：本卷不自动复制，用户点「导入到本题」才落成 W#x 的笔记
           （复制了才能编辑，不复制则跟着原卷更新，两种用法都留着） */
        var wrap = document.createElement('div');
        wrap.className = 'note-from';
        var hd = document.createElement('div');
        hd.className = 'note-from-h';
        hd.textContent = '📌 原卷 ' + q.from + ' 的笔记';
        wrap.appendChild(hd);
        var bd = document.createElement('div');
        bd.className = 'note-from-b';
        bd.textContent = reveal ? sn.t : '作答后显示（先别剧透）';
        if (!reveal) bd.classList.add('muted');
        wrap.appendChild(bd);
        if (reveal) {
          var ib = document.createElement('button');
          ib.className = 'btn btn-sm btn-ghost';
          ib.setAttribute('data-act', 'note-import');
          ib.textContent = '导入到本题';
          wrap.appendChild(ib);
        }
        view.appendChild(wrap);
      }
      view.classList.toggle('hidden', !((n && reveal) || !!sn));
      box.classList.toggle('has-note', !!n || oc > 0 || !!sn);
      badge.textContent = n ? ('已记 · ' + noteTime(n.up || n.at) + (oc ? ' · 选项备注 ' + oc + ' 条' : ''))
        : (sn ? ('原卷 ' + q.from + ' 有笔记') : (oc ? ('选项备注 ' + oc + ' 条') : ''));
      btn.textContent = n ? '编辑' : '写笔记';
      if (viewBtn) viewBtn.classList.toggle('hidden', !(n || oc || sn) || reveal);
      if (!sameEdit) ta.value = n ? n.t : '';
      box.classList.toggle('editing', sameEdit ? true : !!open);
    }

    /* ---------- 选项备注：每个选项后面的 ✎，记这个选项为什么对/错 ---------- */
    var optTimer = null, optPending = null, optEditing = null;

    function scheduleOptSave(key, L, text) {
      optPending = { key: key, L: L, text: text };
      if (optTimer) clearTimeout(optTimer);
      optTimer = setTimeout(function () { optTimer = null; optNoteFlush(); }, 500);
    }
    function optNoteFlush() {
      if (optTimer) { clearTimeout(optTimer); optTimer = null; }
      if (!optPending) return;
      var p = optPending; optPending = null;
      var q2 = QMAP[p.key];
      if (!q2) return;
      setOptNote(q2, p.L, p.text);
      if (q2 === cur()) paintNoteMeta();   /* 角标跟着更新（选项备注 N 条） */
    }
    /* 题卡角标：整题笔记时间 + 选项备注条数 */
    function paintNoteMeta() {
      var q = cur(), n = noteOf(q), oc = Object.keys(optNotesOf(q)).length;
      var sn = srcNoteOf(q);   /* v3.18.0 原卷笔记也算"有内容"，否则角标会被这里刷空 */
      var badge = $('#noteBadge', node), box = $('#qNote', node);
      if (badge) badge.textContent = n
        ? ('已记 · ' + noteTime(n.up || n.at) + (oc ? ' · 选项备注 ' + oc + ' 条' : ''))
        : (sn ? ('原卷 ' + q.from + ' 有笔记') : (oc ? ('选项备注 ' + oc + ' 条') : ''));
      if (box) box.classList.toggle('has-note', !!n || oc > 0 || !!sn);
    }
    function paintOptNotes() {
      var q = cur(), dict = optNotesOf(q);
      /* v3.10.3 防剧透：还没作答时，选项备注的只读蓝条不渲染；
         点「查看笔记」主动看过（noteRevealed）后整题笔记 + 选项备注一起可见，
         手机端没有 ✎，靠这个入口也能看到已写的选项备注。 */
      var answered = !!sess.answers[akey(q)] || !!noteRevealed[q.key];
      $all('.opt-note-add', opts).forEach(function (b) {
        b.classList.toggle('on', optEditing === b.getAttribute('data-letter'));
      });
      $all('.opt-note-wrap', opts).forEach(function (w) {
        var L = w.getAttribute('data-letter');
        var txt = dict[L] || '';
        var editing = optEditing === L;
        w.innerHTML = '';
        w.classList.toggle('show', (!!txt && answered) || editing);
        w.classList.toggle('editing', editing);
        if (editing) {
          var ta = document.createElement('textarea');
          ta.className = 'opt-note-input';
          ta.spellcheck = false;
          ta.value = txt;
          ta.placeholder = '这个选项哪里不对 / 怎么记（停止输入自动保存）';
          ta.addEventListener('input', function () { scheduleOptSave(q.key, L, ta.value); });
          ta.addEventListener('keydown', function (e) {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
              e.preventDefault();
              optNoteFlush();
              optEditing = null;
              paintOptNotes();
            }
          });
          w.appendChild(ta);
          var bar = el('div', 'opt-note-ops');
          var del = el('button', 'btn btn-sm btn-ghost', '删除');
          del.type = 'button';
          del.addEventListener('click', function () {
            setOptNote(q, L, '');
            optEditing = null;
            paintOptNotes();
            toast('已删除该选项备注');
          });
          var done = el('button', 'btn btn-sm', '收起');
          done.type = 'button';
          done.addEventListener('click', function () {
            optNoteFlush();
            optEditing = null;
            paintOptNotes();
          });
          bar.appendChild(del); bar.appendChild(done);
          w.appendChild(bar);
          setTimeout(function () { try { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) {} }, 0);
        } else if (txt && answered) {
          var v = el('div', 'opt-note');
          v.textContent = txt;   /* textContent：笔记内容按纯文本渲染 */
          w.appendChild(v);
        }
      });
      paintNoteMeta();
    }
    function toggleOptNote(L) {
      optNoteFlush();
      if (optEditing === L) { optEditing = null; paintOptNotes(); return; }
      optEditing = L;
      paintOptNotes();
    }

    /* 离开当前题目前把编辑框内容落库（空文本＝删笔记）；无变化不写盘 */
    function noteFlush() {
      if (noteTimer) { clearTimeout(noteTimer); noteTimer = null; }
      var ta = $('#noteText', node);
      if (!ta || !noteKey) return false;
      var q = QMAP[noteKey];
      if (!q) return false;
      var prevN = noteOf(q);
      var prevTxt = prevN ? String(prevN.t || '') : '';
      var had = !!prevN;
      var keep = setNote(q, ta.value);
      /* v3.11.4 自己刚写的笔记：本题本次会话内直接可见，不用再点「查看笔记」。
         只在内容真的变了时解除防剧透——换题/退出时的兜底 flush 会原样回写，
         若也当成「新写」，旧笔记就会被顶开，防剧透形同虚设。 */
      var nowTxt = String(ta.value == null ? '' : ta.value).replace(/\s+$/, '');
      if (keep && nowTxt !== prevTxt) noteRevealed[q.key] = true;
      if (had !== keep) paintCard();   /* 答题卡紫点 / 「有笔记」计数同步 */
      /* v3.18.0 本题没写笔记但原卷有：交回 paintNote 重建原卷卡片，
         否则下面这段手工重绘会把它清成空白（"笔记又没了"的复现路径之一） */
      if (!noteOf(q) && srcNoteOf(q)) { paintNote(false); return had !== keep; }
      var badge = $('#noteBadge', node), btn = $('#btnNoteToggle', node);
      var n = noteOf(q), oc = Object.keys(optNotesOf(q)).length;
      if (badge) badge.textContent = n
        ? ('已记 · ' + noteTime(n.up || n.at) + (oc ? ' · 选项备注 ' + oc + ' 条' : ''))
        : (oc ? ('选项备注 ' + oc + ' 条') : '');
      if (btn) btn.textContent = n ? '编辑' : '写笔记';
      var box = $('#qNote', node);
      if (box) box.classList.toggle('has-note', !!n || oc > 0);
      var view = $('#noteView', node);
      if (view) {
        var rv = !!sess.answers[akey(q)] || noteRevealed[q.key] || box.classList.contains('editing');
        view.textContent = (n && rv) ? n.t : '';
        view.classList.toggle('hidden', !n || !rv);
      }
      return had !== keep;
    }

    /* 答错时自动展开笔记框（只在本题还没写过笔记、且不是考试模式时），不抢焦点 */
    function noteOnWrong(q) {
      if (sess.mode !== 'practice') return;
      if (noteHasContent(db.notes[q.key])) return;
      paintNote(true);
      var ta = $('#noteText', node);
      if (ta) {
        ta.placeholder = '这题答错了，记一笔：错在哪、正确答案怎么记、下次别再踩……';
        var hint = $('#noteHint', node);
        if (hint) hint.textContent = '答错自动展开 · 停止输入后自动保存';
      }
      var btn = $('#btnNoteToggle', node);
      if (btn) btn.classList.add('pulse');
      setTimeout(function () { if (btn) btn.classList.remove('pulse'); }, 1200);
    }

    // build answer card once —— 按题型固定分组（单选→多选→判断），cell 用 data-idx 对应题序
    function pendingOf(q) {
      if (!sess.pending) sess.pending = {};
      var k = akey(q);
      if (sess.pending[k] == null) sess.pending[k] = sortedLetters(sess.answers[k] || '');
      return sess.pending[k];
    }

    /* 练习模式答对后自动进入下一题；最后一题返回 false */
    function autoNext() {
      if (sess.idx < sess.qs.length - 1) {
        sess.idx++;
        persistPos();
        rebuildQuestion();
        return true;
      }
      return false;
    }

    /* 练习模式做到最后一题：全部作答完毕则自动弹出交卷确认（单题组只提示），
       不再停留在最后一页等用户自己找「交卷」。考试/模拟模式不受影响（有计时与确认流程）。 */
    function maybeAutoSubmit() {
      if (!sess || sess.mode !== 'practice' || sess.done) return;
      if (sess.idx !== sess.qs.length - 1) return;
      /* v3.37.0 副本（isRepeat）不参与「未答」统计与自动交卷判断，只看原题 */
      var unanswered = 0;
      sess.qs.forEach(function (q) {
        if (q.isRepeat) return;
        if (!sess.answers[q.key]) unanswered++;
      });
      if (!unanswered) {
        if (sess.qs.length > 1) confirmSubmit();
        else toast('已答完，点「交卷」查看成绩');
      } else {
        toast('已是最后一题，还有 ' + unanswered + ' 题未作答，可点「交卷」结束（未答按错处理）');
      }
    }

    /* v3.20.0 错题插队：练习中答错的题随机插到本次练习的后面再来一遍，做对为止。
       - 只在练习模式生效（考试不插：考卷题量与计分口径不能变）
       - 同一道题一场最多插 3 次（sess.repeats 计数），防止一直错一直插刷不完
       - 后面已经排了这道题的等待重练时不再重复插
       - 插入的是题的浅拷贝（isRepeat + _rn 标记，v3.37.0 起副本有独立作答键 akey）：
         副本答对只算副本，不改原题对错/分数/错题本；副本答错只累计错题次数并再排一个副本 */
    function queueWrongRepeat(q) {
      if (!sess || sess.mode !== 'practice' || sess.done) return;
      sess.repeats = sess.repeats || {};
      var n = sess.repeats[q.key] || 0;
      if (n >= 3) return;
      for (var k = sess.idx + 1; k < sess.qs.length; k++) {
        if (sess.qs[k].key === q.key) return;   /* 已有待重练的实例 */
      }
      var lo = Math.min(sess.idx + 2, sess.qs.length);   /* 至少隔一题再出现 */
      var pos = lo + Math.floor(Math.random() * (sess.qs.length + 1 - lo));
      sess.qs.splice(pos, 0, Object.assign({}, q, { isRepeat: true, _rn: n + 1 }));
      sess.repeats[q.key] = n + 1;
      if (sess.persist && sess.ms) { sess.ms.order = sess.qs.map(function (x) { return x.key; }); }
      persistPos();   /* 中途刷新/离开：插队结果随断点一起存 */
      buildSheet();   /* 格子与分段标题按新题量重建 */
      paintCard();
      var qn = $('#qNo', node);   /* 「第 x / N 题」的总数也要跟着变 */
      if (qn) qn.textContent = '第 ' + (sess.idx + 1) + ' / ' + sess.qs.length + ' 题';
      toast('🔁 答错了——这道题已排到后面第 ' + (pos + 1) + ' 题再练一遍（副本，不改原题对错）');
    }

    /* v3.37.0 练习模式判分落账（原题 / 插队副本分开算）：
       原题答对＝订正完成（移出待订正进档案）；原题答错＝进错题本 + 排重练副本；
       副本答对＝只算副本答对，不改原题对错、分数、错题本状态；
       副本答错＝累计错题次数（进错题本）+ 再排一个副本。
       返回 true 表示已自动翻到下一题（或已到卷末，由调用方 maybeAutoSubmit），调用方直接 return。 */
    function practiceJudge(q, v) {
      var c = correctOf(q);
      if (!c) return false;
      if (q.isRepeat) {
        if (v === c) {
          toast('✓ 副本答对了（第 ' + (q._rn || 1) + ' 次重练）——原题仍记错，错题本里保留');
          return autoNext();
        }
        addWrongRepeat(q);
        noteOnWrong(q);
        queueWrongRepeat(q);
        return false;
      }
      if (v === c) {
        var hadWrong = !!db.wrong[q.key];
        var hadCnt = hadWrong ? (db.wrong[q.key].cnt || 1) : 0;
        correctMark(q);   /* v3.33.0 答对＝订正完成：移出待订正，档案留记录 */
        spotOnCorrect(q, sess.mode);   /* v3.24.0 慢答/难题答对也进抽查池 */
        if (hadWrong) {
          toast('✓ 答对了——本题已订正移出错题本（累计错过 ' + hadCnt + ' 次），记录留在「已订正」里');
        }
        return autoNext();
      }
      addWrong(q);
      noteOnWrong(q);
      queueWrongRepeat(q);
      return false;
    }

    function choose(i) {
      optNoteFlush();   /* 点选项前先把正在编辑的选项备注落库 */
      var q = cur();
      var L = letterAt(i);
      if (q.t === 'multi') {
        var next = pendingOf(q);
        next = next.indexOf(L) >= 0 ? next.replace(L, '') : sortedLetters(next + L);
        /* v3.11.5 判分后锁定：点绿色正确答案＝收藏，点其他一律不改状态 */
        if (sess.mode === 'practice' && sess.answers[akey(q)]) {
          var c9 = correctOf(q);
          if (c9 && sess.answers[akey(q)] !== c9) {
            if (c9.indexOf(L) >= 0) { favOnCorrect(q); return; }
            toast('本题已判分，选项已锁定（点绿色正确答案可收藏）'); return;
          }
          toast('本题已作答，可「清空本题」后重选'); return;
        }
        sess.pending[akey(q)] = next;
        if (sess.mode === 'exam') {
          setAnswer(q, next);
        }
        paintOptions();
        paintCard();
        if (sess.mode === 'exam') { paintNote(false); paintOptNotes(); }  /* exam 作答后笔记切到可见 */
        return;
      }
      if (sess.mode === 'practice' && sess.answers[akey(q)]) {
        var c8 = correctOf(q);
        if (c8 && sess.answers[akey(q)] !== c8) {
          if (L === c8) { favOnCorrect(q); return; }  /* v3.9.4 答错后点正确答案 → 只收藏不改正 */
          toast('正确答案是 ' + (dispTag(q, c8) || c8) + '（当前屏幕，已标绿），点绿色选项即可收藏'); return;
        }
        toast('本题已作答，可「清空本题」后重选'); return;
      }
      setAnswer(q, L);
      if (sess.mode === 'practice') {
        if (practiceJudge(q, L)) return;
        maybeAutoSubmit();  // 最后一题答完自动引导交卷
      } else if (sess.mode === 'exam') {
        /* v3.32.0 考试模式也即时落账（静默，不提示对错）：中途退出/刷新不丢错题；
           之后把答案改成对的也不删——「错过就留」 */
        var ce = correctOf(q);
        if (ce && L !== ce) addWrong(q);
      }
      paintOptions();
      paintCard();
      paintFeedback();
      paintNote(false);   /* 已作答：笔记从「点了才看」切到自动展示（答对已 autoNext 的不经过这里） */
      paintOptNotes();    /* 选项备注蓝条同样在作答后才亮出 */
    }

    function setAnswer(q, v) {
      if (v) sess.answers[akey(q)] = sortedLetters(v);
      else delete sess.answers[akey(q)];
      if (sess.persist) save();
    }

    /* v3.9.3 自动收藏：把本题加进「我的收藏」。返回 true 表示本次是新加入收藏。 */
    function autoFav(q) {
      if (db.fav[q.key]) return false;
      db.fav[q.key] = { pid: q.pid, n: q.n, at: Date.now() };
      save();
      var b = $('[data-act="fav"]', node);   /* 题目右上角星标同步点亮，不用等重绘 */
      if (b) { b.textContent = '★'; b.classList.add('on'); }
      return true;
    }

    /* v3.9.4 答错后点绿色正确答案：只收藏，不改正——
       答案保持你实际选的选项、错题本保留（交卷时按实际作答计分），
       本题进入「我的收藏」，可在收藏答题区重刷；停留在原题不自动跳题。 */
    function favOnCorrect(q) {
      var isNew = autoFav(q);
      paintOptions();
      paintCard();
      paintFeedback();
      toast(isNew ? '已收藏到「我的收藏」✓' : '本题已在收藏');
    }

    function paintOptions() {
      var q = cur();
      var a = sess.answers[akey(q)] || '';
      var c = correctOf(q);
      var showKey = sess.mode === 'practice' && !!a;
      var pending = (sess.mode === 'practice' && q.t === 'multi') ? pendingOf(q) : a;
      $all('.opt', opts).forEach(function (o) {
        var L = o.getAttribute('data-letter');
        /* v3.11.5 只有未作答才显示暂存勾选；判分后勾选状态冻结（sel 跟随已提交答案） */
        var showPend = sess.mode === 'practice' && q.t === 'multi' && !a;
        var sel = (showPend ? pending : a).indexOf(L) >= 0;
        o.classList.toggle('sel', sel);
        o.classList.toggle('correct', showKey && c.indexOf(L) >= 0);
        o.classList.toggle('wrong', showKey && sel && c.indexOf(L) < 0);
        var mk = $('.mark', o);
        if (showKey && c.indexOf(L) >= 0) mk.textContent = '正确答案';
        else if (showKey && sel) mk.textContent = '你的选择';
        else mk.textContent = '';
      });
      var b = $('[data-act="confirm-multi"]', node);
      /* v3.11.5 只有未作答时显示「确认作答」；判分后按钮隐藏，不可重选 */
      var needConfirm = sess.mode === 'practice' && q.t === 'multi' && !sess.answers[akey(q)];
      b.classList.toggle('hidden', !needConfirm);
    }

    function paintFeedback() {
      var box = $('#qFeedback', node);
      var q = cur();
      var a = sess.answers[akey(q)] || '';
      if (sess.mode !== 'practice' || !a) { box.classList.add('hidden'); return; }
      var c = correctOf(q);
      /* 预测题带 src（标准条款 / 法规 / 教材口径），官方题没有这个字段，显示完全不受影响 */
      var srcTxt = q.src ? '　📌 依据：' + q.src : '';
      box.classList.remove('hidden');
      box.className = 'feedback';
      if (!c) {
        box.classList.add('unknown');
        box.textContent = '本题尚未收录参考答案，可在「答案管理」中补充。';
      } else if (a === c) {
        box.textContent = '✓ 回答正确' + (q.an ? '　📖 ' + q.an : '') + srcTxt;
      } else {
        box.classList.add('bad');
        /* v3.35.0 这里的字母是「当前屏幕顺序」的标签（乱序时与绿色项一致），
           和错题本里的「原卷答案」是两套编号，必须写明，否则用户会以为是两回事 */
        var txt = '✗ 回答错误，正确答案（按当前屏幕）：' + (dispTag(q, c) || c).split('').join(' ');
        /* 第 2 次错起才提示，第一次错不用吓人 */
        var nw = wrongCnt(q);
        if (nw >= 2) txt += '　🔁 本题已错 ' + nw + ' 次';
        if (q.an) txt += '　📖 解析：' + q.an;
        box.textContent = txt + srcTxt;
      }
    }

    function paintCard() {
      var done = 0, flag = 0, noted = 0;
      var byT = { single: 0, multi: 0, judge: 0 };
      /* v3.20.0 插队后同一题出现多次：计数按 key 去重，不然已答数会翻倍 */
      var seenK = {};
      sess.qs.forEach(function (q) {
        if (q.isRepeat) return;   /* v3.37.0 副本不计进度：进度只看原题 */
        var d = !!sess.answers[q.key];
        if (d) { done++; byT[q.t]++; }
        if (sess.flags[q.key]) flag++;
        if (noteHasContent(db.notes[q.key])) noted++;
      });
      $all('.pbar-track i', node).forEach(function (f) {
        var t = f.getAttribute('data-type');
        var tot = typeTotals[t] || 1;
        f.style.width = Math.round(byT[t] / tot * 100) + '%';
      });
      $all('.pbar-num', node).forEach(function (n) {
        var t = n.getAttribute('data-num');
        n.textContent = byT[t] + '/' + typeTotals[t];
      });
      $('#infoDone', node).textContent = String(done);
      $('#infoFlag', node).textContent = String(flag);
      var infN = $('#infoNote', node);
      if (infN) infN.textContent = String(noted);
      $('#infoLeft', node).textContent = String(sess.qs.filter(function (q) { return !q.isRepeat; }).length - done);
      $('#cardProgress', node).textContent = done + '/' + sess.qs.length;
      paintSheet();
    }

    function paintSheet() {
      var practice = sess.mode === 'practice';
      for (var i = 0; i < sess.qs.length; i++) {
        var q = sess.qs[i];
        var a = sess.answers[akey(q)];
        var cls = 'sheet-chip';
        if (a) {
          var c = practice ? correctOf(q) : null;
          if (practice && c && a === c) cls += ' ok';
          else if (practice && c) cls += ' bad';
          else cls += ' done';   /* 考试模式已答 / 练习模式未收录答案 */
        }
        if (sess.flags[q.key]) cls += ' flagged';
        if (noteHasContent(db.notes[q.key])) cls += ' has-note';   /* 记过笔记：右下角紫点 */
        if (i === sess.idx) cls += ' cur';
        sheetChips[i].className = cls;
      }
    }

    // footer buttons
    $('[data-act="prev"]', node).addEventListener('click', function () {
      if (sess.idx > 0) { sess.idx--; persistPos(); rebuildQuestion(); }
    });
    $('[data-act="next"]', node).addEventListener('click', function () {
      if (sess.idx < sess.qs.length - 1) { sess.idx++; persistPos(); rebuildQuestion(); }
      else toast('已经是最后一题了');
    });
    $('[data-act="mark"]', node).addEventListener('click', function () {
      var q = cur();
      sess.flags[q.key] = !sess.flags[q.key];
      if (sess.persist) save();
      paintCard();
      toast(sess.flags[q.key] ? '已标记，稍后可在答题卡查看' : '已取消标记');
    });
    $('[data-act="clear"]', node).addEventListener('click', function () {
      var q = cur();
      delete sess.answers[akey(q)];
      if (sess.pending) delete sess.pending[akey(q)];
      if (sess.persist) save();
      delete noteRevealed[q.key];   /* 清空本题＝回到未作答：笔记重新藏起来，防剧透 */
      $('#qNote', node).classList.remove('editing');   /* 编辑框也收起，否则 paintNote 会按「正在编辑」继续显示 */
      paintOptions(); paintCard(); paintFeedback();
      paintNote(false); paintOptNotes();
    });
    $('[data-act="fav"]', node).addEventListener('click', function () {
      var q = cur();
      if (db.fav[q.key]) delete db.fav[q.key];
      else db.fav[q.key] = { pid: q.pid, n: q.n, at: Date.now() };
      save(); rebuildQuestion();
    });

    /* ---- 笔记交互 ---- */
    /* 退出/切页/关页面时由 persistPos 兜底落库（整题笔记 + 选项备注一起） */
    sess.flushNote = function () { optNoteFlush(); noteFlush(); };
    var noteBox = $('#qNote', node);
    if (noteBox) {
      var ta = $('#noteText', node);
      var vb = $('#btnNoteView', node);
      if (vb) vb.addEventListener('click', function () {
        noteRevealed[cur().key] = true;   /* 用户主动看：本题本会话内不再隐藏 */
        paintNote(false);
        paintOptNotes();                  /* 选项备注蓝条一起亮出（手机端靠这个入口看备注） */
      });
      /* v3.18.0 原卷笔记「导入到本题」：委托绑定（view 的内容每次重绘都会重建） */
      var nv = $('#noteView', node);
      if (nv) nv.addEventListener('click', function (e) {
        var t = e.target;
        while (t && t !== nv && (!t.getAttribute || t.getAttribute('data-act') !== 'note-import')) t = t.parentNode;
        if (!t || t === nv) return;
        var q0 = cur(), s0 = srcNoteOf(q0);
        if (!s0) return;
        var rec = db.notes[q0.key] || {};
        rec.pid = q0.pid; rec.n = q0.n;
        rec.t = s0.t;
        rec.at = rec.at || s0.at || Date.now();
        rec.up = Date.now();
        db.notes[q0.key] = rec;
        save();
        paintNote(false);
        paintCard();     /* 答题卡紫点 / 「有笔记」计数同步 */
        toast('已导入原卷 ' + q0.from + ' 的笔记，可继续编辑');
      });
      $('#btnNoteToggle', node).addEventListener('click', function () {
        var willOpen = !noteBox.classList.contains('editing');
        if (!willOpen) noteFlush();          /* 收起＝保存 */
        noteBox.classList.toggle('editing', willOpen);
        if (willOpen) { ta.focus(); ta.setSelectionRange(ta.value.length, ta.value.length); }
      });
      /* 停止输入 700ms 自动保存，换题/退出也不会丢 */
      ta.addEventListener('input', function () {
        if (noteTimer) clearTimeout(noteTimer);
        var hint = $('#noteHint', node);
        if (hint) hint.textContent = '正在保存…';
        noteTimer = setTimeout(function () {
          noteTimer = null;
          noteFlush();
          var h = $('#noteHint', node);
          if (h) h.textContent = '已自动保存 · Ctrl+Enter 收起';
        }, 700);
      });
      ta.addEventListener('keydown', function (e) {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          noteFlush();
          noteBox.classList.remove('editing');
          paintNote(false);   /* 保存后按「自己写的直接可见」重绘正文 */
          toast(noteOf(cur()) ? '笔记已保存' : '笔记已清空');
        }
      });
      $('[data-act="note-save"]', node).addEventListener('click', function () {
        noteFlush();
        noteBox.classList.remove('editing');
        paintNote(false);
        toast(noteOf(cur()) ? '笔记已保存' : '笔记已清空');
      });
      $('[data-act="note-del"]', node).addEventListener('click', function () {
        var q = cur();
        if (!noteOf(q)) { noteBox.classList.remove('editing'); return; }
        showModal('删除本题笔记？', '将清空 #' + q.n + ' 的笔记内容（其他题不受影响）。', '删除', function () {
          if (noteTimer) { clearTimeout(noteTimer); noteTimer = null; }
          delete db.notes[q.key];
          save();
          paintNote(false);
          noteBox.classList.remove('editing');
          paintCard();   /* v3.11.4 答题卡紫点 / 「有笔记」计数同步 */
          toast('笔记已删除');
        });
      });
    }
    $('[data-act="confirm-multi"]', node).addEventListener('click', function () {
      var q = cur();
      var v = pendingOf(q);
      if (!v) { toast('请先选择至少一个选项'); return; }
      var prev = sess.answers[akey(q)] || '';
      var c = correctOf(q);
      /* v3.9.4 已答错的多选：重选后再确认，若选中的正是正确答案 → 只收藏不改正
         （答案保持原错项、错题本保留、停在原题），与单选点绿色答案行为一致 */
      if (sess.mode === 'practice' && c && prev && prev !== c && v === c) {
        favOnCorrect(q);
        return;
      }
      setAnswer(q, v);
      if (practiceJudge(q, v)) return;   /* v3.37.0 原题/副本分开落账（见 practiceJudge） */
      paintOptions(); paintCard(); paintFeedback();
      paintNote(false); paintOptNotes();   /* 已作答：笔记切到可见 */
      maybeAutoSubmit();  // 最后一题答完自动引导交卷
    });
    $('[data-act="toggle-card"]', node).addEventListener('click', function () {
      $('#sideCard', node).classList.toggle('open');
    });
    // 分类模式：单卷会话切到只练该题型的模块会话（保留已答）；「全部」切回整套
    // 临时题组（错题本全部题型重练）没有卷别，改为在当前题组内跳到该题型第一题，不重建会话
    $all('[data-act="jump-type"]', node).forEach(function (b) {
      b.addEventListener('click', function () {
        var mod = b.getAttribute('data-type');
        if (!sess.pid) {
          if (!sess.mixJump) { toast('本练习不支持题型切换'); return; }
          var i = mod === 'all' ? 0 : -1;
          for (var k = 0; k < sess.qs.length && i < 0; k++) { if (sess.qs[k].t === mod) i = k; }
          if (i < 0) { toast('本次练习没有该题型'); return; }
          if (i === sess.idx) return;
          sess.idx = i;
          persistPos();
          rebuildQuestion();
          window.scrollTo(0, 0);
          $('#sideCard', node).classList.remove('open');
          return;
        }
        var pid = sess.pid, mode = sess.mode;
        var ms = modState(pid, mod);
        persistPos();
        if (ms.order && !ms.done) beginSession(pid, mod, mode, {});
        else beginSession(pid, mod, mode, { fresh: true, random: false });
      });
    });
    // 跳转栏：按题号跳转，支持 #850、850、S12（两卷同号时必须带卷前缀才不跳错）
    $('[data-act="jump-no"]', node).addEventListener('click', function () {
      var inp = $('#jumpNo', node);
      var m = /^\s*#?\s*([A-Za-z]*)\s*#?\s*(\d+)\s*$/.exec(String(inp.value || ''));
      if (!m) { toast('请输入题号，如 850 或 S12'); return; }
      var pref = (m[1] || '').toUpperCase(), no = parseInt(m[2], 10);
      var i = -1;
      for (var k = 0; k < sess.qs.length; k++) {
        var x = sess.qs[k];
        if (x.n !== no) continue;
        if (pref) { if (String(x.pid).toUpperCase() !== pref) continue; }
        else if (sess.pid && x.pid !== sess.pid) continue;   /* 单卷会话只匹配本卷 */
        i = k;
        break;
      }
      if (i < 0) { toast('本次练习中没有 ' + (pref ? pref + '#' + no : '第 ' + no + ' 题')); return; }
      sess.idx = i; persistPos(); rebuildQuestion();
      inp.value = '';
    });
    $('#jumpNo', node).addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); $('[data-act="jump-no"]', node).click(); }
    });
    /* ---------- 关键词搜题：匹配题干/选项/知识点/解析，点结果直达该题 ---------- */
    var searchBox = $('#searchKw', node), drop = $('#searchDrop', node);
    var searchTimer = null, searchKw0 = '', searchHits = [];
    function runSearch() {
      var kw = searchBox.value.trim().toLowerCase();
      searchKw0 = kw;
      searchHits = [];
      if (kw.length < 2) { drop.classList.add('hidden'); drop.innerHTML = ''; return; }
      var all = (sess.pid && BY_ID[sess.pid]) ? BY_ID[sess.pid].questions : ALL;   /* 有卷别搜本卷；临时题组搜全部卷 */
      for (var i = 0; i < all.length; i++) {
        var q = all[i];
        var hay = (q.q + ' ' + q.o.join(' ') + ' ' + (q.kp || '') + ' ' + (q.an || '')).toLowerCase();
        if (hay.indexOf(kw) >= 0) { searchHits.push(q); if (searchHits.length >= 60) break; }
      }
      drop.innerHTML = '';
      if (!searchHits.length) {
        drop.appendChild(el('div', 'search-empty', '没有匹配「' + searchBox.value.trim() + '」的题目'));
      } else {
        searchHits.slice(0, 8).forEach(function (q) {
          var r = el('button', 'search-row');
          r.type = 'button';
          var stem = q.q.replace(/\s+/g, ' ');
          r.innerHTML = '<b>' + gid(q) + '</b><span class="st">' + typeName(q.t) + '</span>' +
            '<span class="sq">' + escHtml(stem.slice(0, 46)) + (stem.length > 46 ? '…' : '') + '</span>';
          r.addEventListener('click', function () { gotoHit(q); });
          drop.appendChild(r);
        });
        if (searchHits.length > 8) {
          drop.appendChild(el('div', 'search-more', '共 ' + searchHits.length + ' 条匹配，显示前 8 条；回车直达第一条'));
        }
      }
      drop.classList.remove('hidden');
    }
    function gotoHit(q) {
      drop.classList.add('hidden');
      var i = sess.qs.findIndex(function (x) { return x.key === q.key; });
      if (i >= 0) {   /* 在当前练习里：直接跳过去 */
        sess.idx = i; persistPos(); rebuildQuestion();
        searchBox.value = '';
        return;
      }
      /* 不在当前练习：把全部匹配题组成一个搜索练习，直接落在该题上（断点可续） */
      var qs = searchHits.slice().sort(byPaperNo);
      var at = qs.findIndex(function (x) { return x.key === q.key; });
      showModal('本题不在本次练习中',
        gid(q) + ' 题（' + typeName(q.t) + '）不在当前练习范围。可以把「' + escHtml(searchKw0) + '」匹配到的 <b>' +
        qs.length + '</b> 道题组成一个搜索练习，直接从 ' + gid(q) + ' 开始做（练习模式，进度自动保存）。',
        '直达该题', function () {
          sess = {
            pid: null, mod: null, title: '搜索：' + searchKw0, mode: 'practice', qs: qs,
            answers: {}, flags: {}, idx: Math.max(0, at), st: null, ms: null,
            persist: true, tempKey: 'search', startAt: Date.now(), pending: {},
            deadline: 0, limit: 0, done: false, random: false
          };
          route = 'quiz'; render();
        }, '取消');
      searchBox.value = '';
    }
    searchBox.addEventListener('input', function () {
      if (searchTimer) clearTimeout(searchTimer);
      searchTimer = setTimeout(runSearch, 220);   /* 输入停顿 220ms 再搜，避免每键全库扫 */
    });
    searchBox.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); if (searchHits.length) gotoHit(searchHits[0]); }
      else if (e.key === 'Escape') { drop.classList.add('hidden'); }
    });
    node.addEventListener('click', function (e) {   /* 点搜索框/下拉以外处收起结果 */
      if (!drop.contains(e.target) && e.target !== searchBox) drop.classList.add('hidden');
    });
    /* v3.11.1 交卷弹窗的未答题跳转：注册本视图的跳转实现（离开时在 exit 里置空） */
    quizJump = function (i) {
      sess.idx = i;
      persistPos();
      rebuildQuestion();
      window.scrollTo(0, 0);
    };
    $('[data-act="submit"]', node).addEventListener('click', function () { confirmSubmit(); });
    $('[data-act="exit"]', node).addEventListener('click', function () {
      var answered = Object.keys(sess.answers).length;
      var pid = sess.pid, mode = sess.mode;
      function leave() {
        persistPos();
        sess = null;
        quizJump = null;   /* v3.11.1 离开答题页，跳转回调作废 */
        if (pid) { pick.pid = pid; pick.mode = mode; route = 'paper'; }
        else route = 'home';
        render();
      }
      if (answered && !sess.done) {
        showModal('暂时离开？', '作答进度会保存，下次点「继续」接着做。要换设备继续答，可到「答案管理」点「备份全部进度」，在另一台设备上「恢复备份」即可接着做（未交卷进度也包含在内，错题会合并进对方错题本）。', '离开', leave, '继续答题');
      } else leave();
    });

    rebuildQuestion();
    return node;
  }

  function confirmSubmit() {
    /* v3.11.1 未答题跳转：交卷确认弹窗里列出所有没答的题号，点一下直接跳到那题继续作答 */
    var un = [];
    sess.qs.forEach(function (q, i) {
      if (q.isRepeat) return;   /* v3.37.0 副本不参与交卷扣分，不列未答 */
      if (!sess.answers[q.key]) un.push(i);
    });
    var origN = sess.qs.filter(function (q) { return !q.isRepeat; }).length;   /* v3.37.0 副本不算题量 */
    var msg = '共 ' + origN + ' 题，已答 ' + (origN - un.length) + ' 题';
    if (un.length) msg += '，还有 ' + un.length + ' 题未作答（按错处理），点下方题号可跳过去作答';
    msg += '。交卷后即可查看答案与解析。';
    showModal('确认交卷？', msg, '交卷', function () { evaluateAndFinish(false); });
    if (!un.length) return;
    var m = document.querySelector('#modalRoot .modal-mask:last-child .modal');
    if (!m) return;
    var wrap = el('div', 'un-jump');
    var CAP = 60;  /* 芯片数量上限：再多弹窗塞不下，剩下的下一轮交卷继续跳 */
    un.slice(0, CAP).forEach(function (i) {
      var chip = el('button', 'un-chip', String(i + 1));
      chip.title = '第 ' + (i + 1) + ' 题（未作答），点击跳转';
      chip.addEventListener('click', function () {
        /* 点题号 = 不交卷了，关掉弹窗回到该题 */
        var mask = chip.closest('.modal-mask');
        if (mask && mask.parentNode) mask.parentNode.removeChild(mask);
        if (quizJump) quizJump(i);
      });
      wrap.appendChild(chip);
    });
    if (un.length > CAP) {
      wrap.appendChild(el('div', 'un-more', '…其余 ' + (un.length - CAP) + ' 题未答，先作答上面的题，再次交卷时可继续跳转'));
    }
    m.insertBefore(wrap, m.querySelector('.acts'));
  }

  function evaluateAndFinish(auto) {
    var s = sess;
    /* v3.24.0 防御：旧弹窗残留时（会话已被新题组替换/已退出）再点「交卷」，
       sess 可能是 null 或已换场，直接忽略，不往 evaluate 传 null 崩掉 */
    if (!s || s.done) return;
    var r = evaluate(s);
    var used = usedSec();
    if (s.persist && s.ms) {
      s.ms.done = true;
      s.ms.score = r.score;
      s.ms.total = r.total;
      s.ms.used = Math.round(used);
      s.ms.idx = s.idx;
      s.ms.at = Date.now();
    }
    s.qs.forEach(function (q) {
      if (q.isRepeat) return;   /* v3.37.0 副本不扫：原题错已记，副本对不能把原题订正/把分改对 */
      var c = correctOf(q), a = s.answers[q.key] || '';
      if (!c || !a) return;
      if (a === c) { correctMark(q); spotOnCorrect(q, s.mode); }   /* v3.24.0 交卷扫描同样过抽查判定（exam 只判难题） */
      else addWrong(q);   /* v3.21.1 答对不移出 */
    });
    if (s.persist) {
      var snap = {};
      s.qs.forEach(function (q) {
        if (q.isRepeat) return;   /* v3.37.0 快照只存原题作答 */
        if (s.answers[q.key]) snap[q.key] = s.answers[q.key];
      });
      db.history.push({
        pid: s.pid, mod: s.mod || null, mode: s.mode, score: r.score, total: r.total,
        at: Date.now(), used: Math.round(used), random: !!s.random, snap: snap,
        label: s.title,
        weighted: !!s.weighted   /* 模拟考是 1/2/0.5 配分制，重算历史时要按配分算，不能按题数算 */
      });
      if (db.history.length > 200) db.history = db.history.slice(-200);
      if (s.tempKey) db.temp = null;  /* 交卷后清除断点 */
      save();
    }
    lastResult = { sess: s, r: r, used: used };
    revOnlyWrong = true;   /* 交卷后默认只看错题，正确题按需展开 */
    revShown = REV_PAGE;
    route = 'result';
    render();
    if (auto) toast('时间到，已自动交卷');
  }

  /* ---------------- result ---------------- */
  function viewResult() {
    var node = cloneTpl('tpl-result');
    var s = lastResult.sess, r = lastResult.r;
    var pct = r.total ? r.score / r.total : 0;

    $('#scoreVal', node).textContent = String(r.score);
    $('#scoreOf', node).textContent = '得分 / ' + r.total + (s.weighted ? ' 分' : '');
    $('#resTitle', node).textContent = s.mode === 'exam' ? '交卷完成' : '练习完成';
    var praise = pct >= 0.9 ? '状态非常好，保持手感。' : pct >= 0.75 ? '基础扎实，重点补错题。' : pct >= 0.6 ? '还有提升空间，建议按章节重刷。' : '建议先过一遍错题，再重做本卷。';
    $('#resSub', node).textContent = s.title + ' · 用时 ' + fmtUsed(lastResult.used) + ' · 正确率 ' + Math.round(pct * 100) + '%　' + praise;

    var ring = $('#ring', node);
    var C = 2 * Math.PI * 64;
    ring.setAttribute('stroke-dasharray', String(C));
    ring.setAttribute('stroke-dashoffset', String(C));
    /* 用 style.stroke 而不是 setAttribute：presentation attribute 不解析 var()，切主题时不会跟着变 */
    ring.style.stroke = pct >= 0.8 ? 'var(--ok)' : pct >= 0.6 ? 'var(--brand)' : 'var(--bad)';
    setTimeout(function () {
      ring.style.transition = 'stroke-dashoffset 1s cubic-bezier(.2,.8,.3,1)';
      ring.setAttribute('stroke-dashoffset', String(C * (1 - pct)));
    }, 60);

    var kpis = $('#resKpis', node);
    var kpiList = [['用时', fmtUsed(lastResult.used)]];
    /* 模拟考按 1 / 2 / 0.5 配分，分题型直接给分数；其余模式仍是"答对题数 / 题数" */
    function sTxt(x) { return String(Math.round(x * 10) / 10); }
    TYPES.forEach(function (t) {
      if (r.stat[t][1] > 0) kpiList.push([typeLabel(t), sTxt(r.stat[t][0]) + ' / ' + sTxt(r.stat[t][1]) + (s.weighted ? ' 分' : '')]);
    });
    if (s.weighted) kpiList.push(['总分', sTxt(r.score) + ' / 100 分']);
    kpiList.forEach(function (x) {
      var k = cloneTpl('tpl-kpi');
      $('span', k).textContent = x[0];
      $('b', k).textContent = x[1];
      kpis.appendChild(k);
    });

    var revBox = $('#review', node);
    var toggle = $('#revToggle', node);
    /* 逐题回顾：默认只渲染错题；正确题按 60 条一批展开。
       整卷全量渲染会产生大量 DOM 节点，交卷时明显卡顿。 */
    function revSource() {
      return s.qs.filter(function (q) {
        if (q.isRepeat) return false;   /* v3.37.0 副本只是重练过程，不进成绩回顾 */
        if (!revOnlyWrong) return true;
        var c = correctOf(q), a = s.answers[q.key] || '';
        return !c || a !== c;
      });
    }
    function revItem(q) {
      var item = cloneTpl('tpl-review');
      var c = correctOf(q), a = s.answers[q.key] || '';
      var ok = c && a === c;
      item.classList.toggle('bad', !ok);
      $('.no', item).textContent = gidFull(q);
      var tag = $('.tag', item);
      tag.textContent = typeName(q.t);
      tag.className = typeTagClass(q.t);
      var badge = el('span', 'ans-badge ' + (ok ? 'ok' : (c ? 'bad' : 'mid')), ok ? '答对' : (c ? (a ? '答错' : '未作答') : '未收录答案'));
      $('.badge-wrap', item).appendChild(badge);
      $('.rs', item).textContent = q.q;
      /* v3.34.0 本场开了选项乱序：回顾里的字母要按当时屏幕上的标签给，否则对不上 */
      $('.ro-my span', item).textContent = a
        ? (dispTagRaw(q, a, s.optShuffle, s.optSeed) || a).split('').join(' ') : '未作答';
      $('.ro-ck span', item).textContent = c
        ? (dispTagRaw(q, c, s.optShuffle, s.optSeed) || c).split('').join(' ') : '—';
      if (q.an) item.appendChild(el('p', 'r-an', '📖 解析：' + q.an));
      if (q.src) item.appendChild(el('p', 'r-src', '📌 依据：' + q.src));
      return item;
    }
    function paintReview() {
      var list = revSource();
      revBox.innerHTML = '';
      if (!list.length) {
        revBox.appendChild(el('div', 'empty', revOnlyWrong ? '本次没有错题，全部答对 🎉' : '本次没有可回顾的题目'));
        toggle.textContent = revOnlyWrong ? ('显示全部（' + s.qs.length + ' 题）') : '只看错题';
        return;
      }
      var frag = document.createDocumentFragment();
      list.slice(0, revShown).forEach(function (q) { frag.appendChild(revItem(q)); });
      revBox.appendChild(frag);
      var rest = list.length - revShown;
      if (rest > 0) {
        var more = el('button', 'btn more-btn',
          '再显示 ' + Math.min(REV_PAGE, rest) + ' 条（还有 ' + rest + ' 条）');
        more.addEventListener('click', function () { revShown += REV_PAGE; paintReview(); });
        revBox.appendChild(more);
      }
      toggle.textContent = revOnlyWrong ? ('显示全部（' + s.qs.length + ' 题）') : '只看错题';
    }
    paintReview();
    toggle.addEventListener('click', function () {
      revOnlyWrong = !revOnlyWrong;
      revShown = REV_PAGE;
      paintReview();
    });

    $('[data-act="retry"]', node).addEventListener('click', function () {
      if (s.persist && s.pid) redoModule(s.pid, s.mod || 'all', s.mode, s.random);
      else beginSet(s.qs.map(function (q) { return q; }), s.title, s.mode, s.random, s.persist);
    });
    $('[data-act="to-paper"]', node).addEventListener('click', function () {
      if (s.pid) { pick.pid = s.pid; pick.mode = s.mode; route = 'paper'; render(); }
      else { route = 'home'; render(); }
    });
    $('[data-act="to-wrong"]', node).addEventListener('click', function () { route = 'wrong'; render(); });
    $('[data-act="home"]', node).addEventListener('click', function () { route = 'home'; render(); });
    return node;
  }

  /* 生成可打印 / 可存 Word 的题目列表 HTML（错题本、收藏导出用） */
  function escHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }
  function buildListHtml(kind, qs, titleOverride) {
    var title = titleOverride || (kind === 'wrong' ? '错题本' : '我的收藏');
    var rows = qs.map(function (q) {
      var c = correctOf(q);
      var opts = q.o.map(function (o, j) {
        var L = letterAt(j);
        var mark = c && c.indexOf(L) >= 0 ? ' <b style="color:green">✓</b>' : '';
        return '<p style="margin:2px 0 2px 1em">' + L + '．' + escHtml(o) + mark + '</p>';
      }).join('');
      return '<div style="margin:0 0 16px;page-break-inside:avoid">' +
        '<p style="margin:0"><b>' + gidFull(q) + '（' + typeName(q.t) + '）</b>　' + escHtml(q.q) + '</p>' +
        opts +
        '<p style="margin:4px 0 0;color:green">答案：' + escHtml(c || '—') +
        (q.kp ? '　｜　知识点：' + escHtml(q.kp) : '') + '</p>' +
        (q.an ? '<p style="margin:2px 0 0;color:#555">解析：' + escHtml(q.an) + '</p>' : '') +
        (q.src ? '<p style="margin:2px 0 0;color:#92400e">依据：' + escHtml(q.src) + '</p>' : '') +
        '</div>';
    }).join('');
    return '<!DOCTYPE html><html><head><meta charset="utf-8"><title>' + title + '</title></head>' +
      '<body style="font-family:\'Microsoft YaHei\',sans-serif;font-size:12pt;line-height:1.7;max-width:800px;margin:0 auto">' +
      '<h2>' + title + '（' + qs.length + ' 题）· 人工智能系统集成 · 理论题库</h2>' + rows + '</body></html>';
  }
  function downloadBlob(content, mime, filename) {
    var blob = new Blob([content], { type: mime });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }

  /* 唯一会往本地写文件的入口：用户主动点「备份到本地」才下载。
     清空作答、答错、翻题等一切自动流程都不下载，数据只留在浏览器 localStorage。 */
  function exportAllBackup() {
    var d = new Date();
    var stamp = d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate()) + '_' + pad2(d.getHours()) + pad2(d.getMinutes());
    /* backupVer:2 外壳：携带导出设备名，对方恢复时错题/笔记按来源合并标记 */
    var pack = { backupVer: 2, deviceName: deviceName(), exportedAt: Date.now(), db: db };
    downloadBlob(JSON.stringify(pack, null, 2), 'application/json', '练习进度备份_' + stamp + '.json');
    var mid = db.temp && db.temp.order && Object.keys(db.temp.answers || {}).length ? '、未交卷的临时练习' : '';
    toast('已导出全部进度（作答位置' + mid + '、错题、收藏、笔记 ' + noteCount() + ' 条、历史记录）——发到另一台设备「恢复备份」即可接着答，错题与笔记会合并进对方');
  }

  /* ---------------- lists ---------------- */
  function viewList(kind) {
    var node = cloneTpl('tpl-list');
    var title = kind === 'wrong' ? '错题本' : '我的收藏';
    $('#listTitle', node).textContent = title;
    var desc = $('#listDesc', node);
    var body = $('#listBody', node);
    var filter = 'all';
    var reviewMode = false;
    var srcFilter = 'all';
    var paperFilter = 'all';   /* v3.32.0 按题库筛选：只看官方题库 / 最后比赛题库的错题 */
    var sortMode = 'time';   /* time=最早错在前（默认）；cnt=错得最多在前；recent=最近错在前 */
    /* v3.33.0 错题本两个视图：
       cur = 待订正（db.wrong，答错进来、答对出去）
       done = 已订正（db.wrongDone，只留记录，可回顾/重练/放回） */
    var wrongView = 'cur';
    function mapOf() {
      if (kind !== 'wrong') return db.fav;
      return wrongView === 'done' ? db.wrongDone : db.wrong;
    }
    function isDoneView() { return kind === 'wrong' && wrongView === 'done'; }

    function allQs() {
      var mp = mapOf();
      var keys = Object.keys(mp);
      /* 收藏：最新在前，不受错题排序下拉影响 */
      if (kind !== 'wrong') {
        return keys.sort(function (a, b) { return (mp[b].at || 0) - (mp[a].at || 0); })
          .map(function (k) { return QMAP[k]; }).filter(Boolean);
      }
      /* 错题：默认 at 升序＝最先错的先练；其余两种按累计次数 / 最近一次 */
      keys.sort(function (a, b) {
        var A = mp[a] || {}, B = mp[b] || {};
        if (sortMode === 'cnt') {
          var d = (B.cnt || 1) - (A.cnt || 1);
          if (d) return d;
          return (A.at || 0) - (B.at || 0);   /* 同次数时仍是先错的先练 */
        }
        if (sortMode === 'recent') return (B.last || B.at || 0) - (A.last || A.at || 0);
        return (A.at || 0) - (B.at || 0);
      });
      return keys.map(function (k) { return QMAP[k]; }).filter(Boolean);
    }
    function sessLabel(h) {
      return h.label || ((h.pid && BY_ID[h.pid] ? BY_ID[h.pid].title : '混合练习') +
        ' · ' + (h.mod ? modLabel(h.mod) : '混合') + ' · ' + (h.mode === 'exam' ? '考试' : '练习'));
    }
    /* 该错题最近一次做错的那次练习（从最新交卷记录往前找第一个含该题答错的快照） */
    function originOf(k) {
      var q = QMAP[k]; if (!q) return null;
      var c = correctOf(q); if (!c) return null;
      for (var i = db.history.length - 1; i >= 0; i--) {
        var h = db.history[i];
        if (h.snap && h.snap[k] && h.snap[k] !== c) return h;
      }
      return null;
    }
    /* 场次筛选后的错题（保持 allQs 的 at 升序），列表和题型入口共用 */
    function srcQs() {
      var arr = allQs();
      /* v3.32.0 题库筛选：两套题库的错题混在一本里，先按 pid 收窄 */
      if (kind === 'wrong' && paperFilter !== 'all') {
        arr = arr.filter(function (q) { return q.pid === paperFilter; });
      }
      if (kind === 'wrong' && srcFilter !== 'all') {
        arr = arr.filter(function (q) {
          var o = originOf(q.key);
          return srcFilter === 'none' ? !o : (o && String(o.at) === srcFilter);
        });
      }
      return arr;
    }
    function visibleQs() {
      var arr = srcQs();
      if (filter !== 'all') arr = arr.filter(function (q) { return q.t === filter; });
      return arr;
    }
    /* 题型重练的题组：全部 = 单选→多选→判断三段，各段内仍是 at 升序。
       只 filter/concat，不 sort、不碰 db，避免污染列表顺序 */
    function groupQs(t) {
      var base = srcQs();
      if (t !== 'all') return base.filter(function (q) { return q.t === t; });
      var out = [];
      ['single', 'multi', 'judge'].forEach(function (x) {
        base.forEach(function (q) { if (q.t === x) out.push(q); });
      });
      return out;
    }
    function fmtDate(t) {
      var d = new Date(t || Date.now());
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
        ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }
    function reviewRows() {
      var items = db.history.slice().reverse();
      if (!items.length) {
        body.appendChild(el('div', 'empty', '还没有练习记录，做完一套卷子后这里就能回顾 📚'));
        return;
      }
      items.forEach(function (h) {
        var row = el('div', 'row');
        var left = el('div', 'grow');
        left.appendChild(el('div', 'qtext', h.label || ((h.pid && BY_ID[h.pid] ? BY_ID[h.pid].title : '混合练习') +
          ' · ' + (h.mod ? modLabel(h.mod) : '混合') + ' · ' + (h.mode === 'exam' ? '考试' : '练习'))));
        left.appendChild(el('div', 'qsub', fmtDate(h.at) + ' · 得分 ' + h.score + '/' + (h.total || 100) +
          ' · 用时 ' + fmtUsed(h.used || 0) + (h.random ? ' · 随机' : '')));
        row.appendChild(left);
        if (h.snap) {
          var n = wrongKeysOf(h).length;
          var btn = el('button', 'btn btn-sm btn-ghost', '错题 ' + n + ' 道 →');
          btn.addEventListener('click', function () { reviewH = h; route = 'review'; render(); });
          row.appendChild(btn);
        } else {
          row.appendChild(el('span', 'hint', '无快照，不可回顾'));
        }
        body.appendChild(row);
      });
    }
    function paint() {
      body.innerHTML = '';
      paintTypes();   /* 题数跟随场次筛选变化；练习回顾 tab 里整体隐藏 */
      if (kind === 'wrong' && bankSel) fillBank();   /* 移除/新增错题后，题库下拉的题数同步 */
      if (reviewMode) {
        desc.textContent = '按交卷顺序回顾每一次练习的错题（带快照的练习才可回顾）。';
        reviewRows();
        return;
      }
      if (kind === 'wrong') {
        var mp = mapOf();
        var nSrc = Object.keys(db.wrong).filter(function (k) { return db.wrong[k] && db.wrong[k].src; }).length;
        var nWait = Object.keys(db.wrong).length;
        var nDone = Object.keys(db.wrongDone || {}).length;
        var scope = (paperFilter === 'all' ? '全部题库' : '「' + bankTitle(paperFilter) + '」');
        var listSum = wrongSum(mp);
        if (isDoneView()) {
          desc.textContent = scope + '已订正 ' + nDone + ' 道，这些题累计错过 ' + listSum +
            ' 次。答对即从待订正移到这里归档，记录一直留着；再答错会自动回到待订正、次数接着累加。' +
            '可以「查看」再验一遍，或「放回待订正」。';
        } else {
          desc.textContent = scope + '待订正 ' + nWait + ' 道（当前筛选 ' + visibleQs().length + ' 道），累计答错 ' + listSum + ' 次' +
            (nSrc ? '，其中 ' + nSrc + ' 道来自其他设备的备份' : '') +
            '。答对就自动移出待订正、记进「已订正」（' + nDone + ' 道）——错题记录不会丢，随时能回顾；' +
            '确认不再练可手动移除。每次交卷的错题可在「练习回顾」按次查看。';
        }
      } else {
        desc.textContent = '共 ' + allQs().length + ' 道。点上方「开始练习」进入收藏答题区，按练习模式作答（答对答错即时反馈）。';
      }
      var qs = visibleQs();
      if (!qs.length) {
        var emptyTxt;
        if (kind !== 'wrong') {
          emptyTxt = filter === 'all' ? '还没有收藏，点题目右上角 ☆ 收藏' : '该题型下没有收藏';
        } else if (isDoneView()) {
          emptyTxt = paperFilter !== 'all' || filter !== 'all'
            ? '该筛选下还没有已订正的题'
            : '还没有已订正的题——错题答对后会自动归档到这里，错几次、什么时候订正的都留着';
        } else {
          var anyDone = Object.keys(db.wrongDone || {}).length;
          emptyTxt = filter !== 'all' ? '该题型下没有待订正的错题'
            : (anyDone ? '待订正里没有题了，干净 🎉 已订正的记录在「已订正」里'
              : '还没有错题，去刷一套卷子吧 📚');
        }
        body.appendChild(el('div', 'empty', emptyTxt));
      }
      qs.forEach(function (q) {
        var row = cloneTpl('tpl-row');
        var tag = $('.tag', row);
        tag.textContent = typeName(q.t);
        tag.className = typeTagClass(q.t);
        $('.qtext', row).textContent = gidFull(q) + ' · ' + q.q;
        var c = correctOf(q);
        var sub = $('.qsub', row);
        sub.textContent = c ? ('原卷答案：' + c.split('').join(' ')) : '答案未收录';
        /* 累计答错次数：错得越多标得越重，一眼看出哪些是硬骨头 */
        if (kind === 'wrong') {
          var rec = mapOf()[q.key] || {};
          var cnt = rec.cnt || 1;
          var cb = el('span', 'cnt-badge' + (cnt >= 3 ? ' hot' : ''), '错 ' + cnt + ' 次');
          cb.title = '本题累计答错 ' + cnt + ' 次' +
            (rec.last ? '，最近一次 ' + fmtDate(rec.last) : '') +
            (rec.at ? '，第一次 ' + fmtDate(rec.at) : '');
          sub.appendChild(cb);
          if (isDoneView()) {
            /* 已订正档案：订正几次 + 订正时间，记录本身就是「曾经错过」的凭据 */
            var fb2 = el('span', 'fix-badge', '已订正 ' + (rec.fixN || 1) + ' 次');
            fb2.title = '订正于 ' + fmtDate(rec.fixAt || rec.last) + '；记录保留，再答错会自动回到待订正';
            sub.appendChild(fb2);
            sub.appendChild(el('span', 'origin-info',
              '订正于 ' + fmtDate(rec.fixAt || rec.last)));
          } else if (rec.fixN) {
            /* 从已订正被打回来又答错的题：把「曾经订正过几次」一并标出来 */
            var fb3 = el('span', 'fix-badge', '曾订正 ' + rec.fixN + ' 次');
            fb3.title = '这题之前订正过 ' + rec.fixN + ' 次，后来又答错了，所以回到待订正';
            sub.appendChild(fb3);
          }
        }
        /* 来自备份的错题显示来源标记 */
        var srcRec = (kind === 'wrong') ? ((db.wrong[q.key] || db.wrongDone[q.key] || {})) : {};
        if (kind === 'wrong' && srcRec.src) {
          sub.appendChild(el('span', 'src-badge', '来自「' + srcRec.src + '」的备份'));
        }
        /* 该题最近一次做错来自哪次练习 */
        if (kind === 'wrong' && !reviewMode) {
          var o = originOf(q.key);
          if (o) sub.appendChild(el('span', 'origin-info',
            '来自练习：' + sessLabel(o) + '（' + fmtDate(o.at) + '）'));
        }
        /* 写过笔记的题：列表里直接把笔记摘要带出来（点「查看」进单题即可改） */
        var nt = db.notes[q.key];
        if (noteHasContent(nt)) {
          var nsum = nt.t || ('选项备注 ' + Object.keys(nt.o || {}).length + ' 条');
          var nb = el('span', 'note-badge-row',
            '📝 ' + (nsum.length > 70 ? nsum.slice(0, 70) + '…' : nsum));
          nb.title = nt.t || '';
          sub.appendChild(nb);
        }
        $('[data-act="row-go"]', row).addEventListener('click', function () {
          beginSet([q], gidFull(q) + ' 单题重练', 'practice');
        });
        var rowDel = $('[data-act="row-del"]', row);
        if (isDoneView()) {
          /* 已订正视图：行上多一个「放回待订正」，方便手动把题打回重练队列 */
          rowDel.textContent = '删除记录';
          var backBtn = el('button', 'btn btn-sm btn-ghost', '放回待订正');
          backBtn.setAttribute('data-act', 'row-back');
          backBtn.title = '把这道题从档案移回待订正列表（记录仍保留错题次数）';
          backBtn.addEventListener('click', function () {
            var d0 = db.wrongDone[q.key];
            if (!d0) return;
            db.wrong[q.key] = {
              pid: d0.pid || q.pid, n: d0.n || q.n,
              at: d0.at || Date.now(), last: d0.last || Date.now(),
              cnt: d0.cnt || 1, fixN: d0.fixN || 0, fixAt: d0.fixAt || 0
            };
            delete db.wrongDone[q.key];
            delete db.wrongFixed[q.key];   /* 回到待订正：底账并入 cnt，不再单算一份 */
            delete db.wrongGone[q.key];    /* 撤掉可能残留的墓碑，别让它挡住后续自愈 */
            save(); paint(); paintNav();
            toast('已放回待订正');
          });
          row.insertBefore(backBtn, rowDel);
        }
        rowDel.addEventListener('click', function () {
          if (isDoneView()) {
            delete db.wrongDone[q.key];
            delete db.wrongFixed[q.key];
            db.wrongGone[q.key] = Date.now();   /* 墓碑：旧数据自愈时也不会把它补回来 */
            save(); paint(); paintNav();
            toast('已删除该题的订正记录');
            return;
          }
          delete mapOf()[q.key];
          if (kind === 'wrong') db.wrongGone[q.key] = Date.now();   /* 墓碑：自愈补录不再补回 */
          save(); paint();
          paintNav();   /* v3.16.0 这份列表也能移出错题本，顶栏计数同步 */
        });
        body.appendChild(row);
      });
    }

    var filterRow = el('div', 'filter-row');
    [['all', '全部'], ['single', '单选'], ['multi', '多选'], ['judge', '判断']].forEach(function (f) {
      var b = el('button', 'fbtn' + (f[0] === 'all' ? ' on' : ''), f[1]);
      b.addEventListener('click', function () {
        filter = f[0];
        $all('.fbtn', filterRow).forEach(function (x) { x.classList.toggle('on', x === b); });
        paint();
      });
      filterRow.appendChild(b);
    });
    $('.panel', node).insertBefore(filterRow, body);

    /* 错题排序：列表、题型卡、重练题组三处共用同一个顺序。
       收藏页不加——收藏本来就是「最新在前」 */
    if (kind === 'wrong') {
      var sortSel = document.createElement('select');
      sortSel.className = 'src-select sort-select';
      sortSel.title = '错题排序方式（列表、题型卡、重练顺序同步）';
      [['time', '最早错在前'], ['cnt', '错得最多在前'], ['recent', '最近错在前']]
        .forEach(function (o) {
          var op = document.createElement('option');
          op.value = o[0];
          op.textContent = o[1];
          sortSel.appendChild(op);
        });
      sortSel.value = sortMode;
      sortSel.addEventListener('change', function () {
        sortMode = sortSel.value;
        paint();
      });
      filterRow.appendChild(sortSel);
    }

    if (kind === 'wrong') {
      var tabRow = el('div', 'filter-row');
      var tCur = el('button', 'fbtn on', '待订正');
      var tDone = el('button', 'fbtn', '已订正');
      var tRev = el('button', 'fbtn', '练习回顾');
      function setTabs(which) {
        reviewMode = (which === 'rev');
        wrongView = (which === 'done') ? 'done' : 'cur';
        [tCur, tDone, tRev].forEach(function (b) { b.classList.remove('on'); });
        (which === 'cur' ? tCur : which === 'done' ? tDone : tRev).classList.add('on');
        filterRow.style.display = reviewMode ? 'none' : '';
        srcSel.style.display = reviewMode ? 'none' : '';
        if (bankSel) bankSel.style.display = reviewMode ? 'none' : '';
        if (!reviewMode) fillSrc();
        refreshStartLabel();   /* 「开始重练」/「再练一遍」跟着视图换 */
        paint();
      }
      tCur.addEventListener('click', function () { setTabs('cur'); });
      tDone.addEventListener('click', function () { setTabs('done'); });
      tRev.addEventListener('click', function () { setTabs('rev'); });
      tabRow.appendChild(tCur); tabRow.appendChild(tDone); tabRow.appendChild(tRev);
      $('.panel', node).insertBefore(tabRow, filterRow);

      /* 按练习场次筛选当前错题 */
      var srcSel = document.createElement('select');
      srcSel.className = 'src-select';
      srcSel.title = '只看某一次练习产生的错题';
      function fillSrc() {
        srcSel.innerHTML = '';
        var opt0 = document.createElement('option');
        opt0.value = 'all';
        opt0.textContent = '全部练习';
        srcSel.appendChild(opt0);
        var byAt = {};
        Object.keys(mapOf()).forEach(function (k) {
          var o = originOf(k);
          if (o) {
            if (!byAt[o.at]) byAt[o.at] = { h: o, n: 0 };
            byAt[o.at].n++;
          }
        });
        var none = Object.keys(mapOf()).filter(function (k) { return !originOf(k); }).length;
        Object.keys(byAt).sort(function (a, b) { return b - a; }).forEach(function (at) {
          var x = byAt[at];
          var op = document.createElement('option');
          op.value = String(at);
          op.textContent = sessLabel(x.h) + ' · ' + fmtDate(Number(at)) + '（' + x.n + ' 题）';
          srcSel.appendChild(op);
        });
        if (none) {
          var opN = document.createElement('option');
          opN.value = 'none';
          opN.textContent = '其他来源（备份导入等）· ' + none + ' 题';
          srcSel.appendChild(opN);
        }
        if (srcFilter !== 'all' && srcFilter !== 'none' && !byAt[Number(srcFilter)]) srcFilter = 'all';
        srcSel.value = srcFilter;
      }
      fillSrc();
      srcSel.addEventListener('change', function () { srcFilter = srcSel.value; paint(); });
      $('.panel', node).insertBefore(srcSel, filterRow);

      /* v3.32.0 按题库筛选：错题本现在是两套题库共用（官方题库 T + 最后比赛题库 F），
         做完整套要能只看其中一套；列表、题型卡、重练、打印、导出都跟随这个筛选 */
      var bankSel = document.createElement('select');
      bankSel.className = 'src-select bank-select';
      bankSel.title = '只看某一套题库的错题（列表/题型卡/重练/打印/导出同步）';
      /* 用 var 定义而不是 function 声明：paint() 在外面也要调用它，
         块级函数声明在严格模式下只在 if 块内可见（会报 fillBank is not defined） */
      var fillBank = function () {
        bankSel.innerHTML = '';
        var all = document.createElement('option');
        all.value = 'all';
        all.textContent = '全部题库（' + Object.keys(mapOf()).length + ' 题）';
        bankSel.appendChild(all);
        PAPERS.forEach(function (p) {
          var n = Object.keys(mapOf()).filter(function (k) {
            var q = QMAP[k];
            return q && q.pid === p.id;
          }).length;
          var op = document.createElement('option');
          op.value = p.id;
          op.textContent = p.title + '（' + n + ' 题）';
          bankSel.appendChild(op);
        });
        if (paperFilter !== 'all' && !BY_ID[paperFilter]) paperFilter = 'all';
        bankSel.value = paperFilter;
      };
      fillBank();
      bankSel.addEventListener('change', function () { paperFilter = bankSel.value; paint(); });
      $('.panel', node).insertBefore(bankSel, filterRow);
    }

    /* ---------- 按题型重练：四张卡（单选/多选/判断/全部），与平时练习页同一套 .mod-card ---------- */
    var typeBlock = null, typeCards = [];
    if (kind === 'wrong') {
      typeBlock = el('div', 'wrong-types');
      var wtHead = el('div', 'wt-head', '按题型重练');
      var wtSort = el('span', '', '每组最早错在前');
      wtHead.appendChild(wtSort);
      typeBlock.appendChild(wtHead);
      var typeGrid = el('div', 'mod-grid');
      [['single', '单选题'], ['multi', '多选题'], ['judge', '判断题'], ['all', '全部题型']]
        .forEach(function (m) {
          var card = el('div', 'mod-card');
          var top = el('div', 'mod-top');
          top.appendChild(el('span', 'mod-name', m[1]));
          var cnt = el('span', 'mod-count', '0 题');
          top.appendChild(cnt);
          card.appendChild(top);
          var meta = el('div', 'mod-meta', '');
          card.appendChild(meta);
          var ops = el('div', 'mod-ops');
          var btn = el('button', 'btn btn-primary btn-sm', '开始');
          btn.type = 'button';
          btn.setAttribute('data-act', 'wrong-start');
          btn.setAttribute('data-type', m[0]);
          btn.addEventListener('click', function () {
            var qs = groupQs(m[0]);
            if (!qs.length) { toast('该题型下没有错题'); return; }
            /* 不传 persistOpt：错题重练本来就不留断点，和「开始重练」一致；
               mixJump 让混合题组在答题页显示题型跳转（单选题卡进去只有一种题型，仍然按单题型处理） */
            beginSet(qs, '错题本 · ' + m[1] + '重练（' + qs.length + ' 题）', 'practice',
              false, false, null, { mixJump: true });
          });
          ops.appendChild(btn);
          card.appendChild(ops);
          typeGrid.appendChild(card);
          typeCards.push({ t: m[0], count: cnt, meta: meta, btn: btn });
        });
      typeBlock.appendChild(typeGrid);
    }
    /* 卡片只建一次，这里只改数字/可用态，避免 paint() 反复绑监听 */
    var SORT_LABEL = { time: '最早错在前', cnt: '错多在前', recent: '最近错在前' };
    function paintTypes() {
      if (!typeBlock) return;
      typeBlock.style.display = reviewMode ? 'none' : '';
      if (wtHead && wtHead.firstChild) wtHead.firstChild.nodeValue = isDoneView() ? '按题型再练一遍' : '按题型重练';
      if (wtSort) wtSort.textContent = '每组' + SORT_LABEL[sortMode];
      var mm = mapOf();
      typeCards.forEach(function (c) {
        var list = groupQs(c.t);
        var n = list.length;
        var sum = 0;
        list.forEach(function (q) { var r2 = mm[q.key] || {}; sum += (r2.cnt || 1); });
        c.count.textContent = n + ' 题';
        c.btn.disabled = !n;
        var emptyHint = isDoneView() ? '暂无可再练的题' : '暂无错题';
        c.meta.textContent = !n ? emptyHint
          : ('累计错 ' + sum + ' 次 · ' +
            (c.t === 'all' ? '单选 → 多选 → 判断' : SORT_LABEL[sortMode]));
      });
    }
    if (typeBlock) $('.panel', node).insertBefore(typeBlock, filterRow);

    var bStart = $('[data-act="list-practice"]', node);
    function listTag() {
      if (kind !== 'wrong') return '我的收藏';
      return isDoneView() ? '错题本 · 已订正' : '错题本 · 待订正';
    }
    function refreshStartLabel() {
      bStart.textContent = kind === 'wrong'
        ? (isDoneView() ? '再练一遍' : '开始重练')
        : '⭐ 开始练习（收藏答题区）';
    }
    refreshStartLabel();
    bStart.addEventListener('click', function () {
      var qs = visibleQs();
      if (!qs.length) { toast('列表是空的'); return; }
      /* 收藏题目进入专属答题区：练习模式、按当前筛选列表作答 */
      beginSet(qs, kind === 'wrong' ? listTag() + ' · 重练（' + qs.length + ' 题）' : '我的收藏 · 练习', 'practice');
    });
    /* 打印 / 导出 Word（按当前筛选的列表） */
    var bPrint = el('button', 'btn', '🖨 打印');
    bPrint.addEventListener('click', function () {
      var qs = visibleQs();
      if (!qs.length) { toast('列表是空的'); return; }
      var w = window.open('', '_blank');
      if (!w) { toast('浏览器拦截了弹窗，请允许弹窗后重试'); return; }
      w.document.write(buildListHtml(kind, qs, kind === 'wrong' ? listTag() : null));
      w.document.close();
      w.focus();
      setTimeout(function () { w.print(); }, 300);
    });
    var bWord = el('button', 'btn', '⬇ 导出 Word');
    bWord.addEventListener('click', function () {
      var qs = visibleQs();
      if (!qs.length) { toast('列表是空的'); return; }
      downloadBlob('\ufeff' + buildListHtml(kind, qs, kind === 'wrong' ? listTag() : null),
        'application/msword', (kind === 'wrong' ? listTag() : title).replace(/ /g, '') + '_' + qs.length + '题.doc');
      toast('已导出 ' + qs.length + ' 题（.doc 可用 Word/WPS 打开）');
    });
    $('#listOps', node).appendChild(bPrint);
    $('#listOps', node).appendChild(bWord);
    $('[data-act="list-clear"]', node).addEventListener('click', function () {
      if (!allQs().length) return;
      var what = kind === 'wrong' ? (isDoneView() ? '已订正记录' : '待订正错题') : title;
      showModal('清空' + what + '？',
        isDoneView() ? '这些题会从「已订正」档案里彻底删掉（错题次数与订正记录一起消失），该操作不可撤销。'
          : '待订正列表会清空；已经订正归档的记录仍在「已订正」里，不受影响。该操作不可撤销。',
        '清空', function () {
          var mp = mapOf();
          allQs().forEach(function (q) {
            delete mp[q.key];
            if (kind === 'wrong') {
              db.wrongGone[q.key] = Date.now();   /* 墓碑：别被自愈补录回来 */
              if (isDoneView()) delete db.wrongFixed[q.key];
            }
          });
          save(); paint(); paintNav();
        });
    });
    paint();
    return node;
  }

  /* ---------------- 待抽查（v3.24.0） ----------------
     慢答/难题答对自动进池；「抽查练习」随机抽 SPOT_CFG.drawN 道再考，
     答得又快又对攒够 passNeed 次自动出池，答错照常转进错题本。 */
  function viewSpot() {
    var node = cloneTpl('tpl-list');
    $('#listTitle', node).textContent = '待抽查';
    var desc = $('#listDesc', node);
    var body = $('#listBody', node);
    var ops = $('#listOps', node);
    var bGo = $('[data-act="list-practice"]', ops);
    var bClear = $('[data-act="list-clear"]', ops);
    /* fmtDate 在 viewList 内部是局部函数，这里自己定义一份（与 viewNotes 同样做法） */
    function fmtDate(t) {
      var d = new Date(t || Date.now());
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
        ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }

    function poolQs() {
      return Object.keys(db.spot).map(function (k) { return QMAP[k]; }).filter(Boolean);
    }
    function paint() {
      body.innerHTML = '';
      var qs = poolQs();
      var nSlow = 0, nHard = 0;
      Object.keys(db.spot).forEach(function (k) {
        var r = db.spot[k].r || {};
        if (r.slow) nSlow++;
        if (r.hard) nHard++;
      });
      desc.textContent = '共 ' + qs.length + ' 道：' + nSlow + ' 道答得慢（超过 ' +
        Math.round(SPOT_CFG.slowMs / 1000) + ' 秒）、' + nHard + ' 道难题（多选 / 长题干）。' +
        '抽查中 ' + Math.round(SPOT_CFG.quickMs / 1000) + ' 秒内答对、连续 ' + SPOT_CFG.passNeed +
        ' 次自动出池；答错转进错题本。' +
        (qs.length ? '刷题时慢题和难题会自动进来，不用手动加。' : '现在池子是空的——正常刷题时慢题和难题会自动进来。');
      bGo.textContent = '🎲 抽查练习（随机 ' + Math.min(SPOT_CFG.drawN, qs.length) + ' 题）';
      if (!qs.length) {
        body.appendChild(el('div', 'empty', '池子是空的 🎉'));
        return;
      }
      /* 最近触发的在前：刚暴露的薄弱点先考 */
      qs.sort(function (a, b) { return (db.spot[b.key].last || 0) - (db.spot[a.key].last || 0); });
      qs.forEach(function (q) {
        var row = cloneTpl('tpl-row');
        var tag = $('.tag', row);
        tag.textContent = typeName(q.t);
        tag.className = typeTagClass(q.t);
        $('.qtext', row).textContent = gidFull(q) + ' · ' + q.q;
        var sub = $('.qsub', row);
        var c = correctOf(q);
        sub.textContent = c ? ('原卷答案：' + c.split('').join(' ')) : '答案未收录';
        var s = db.spot[q.key];
        var bits = [];
        if (s.r && s.r.slow) bits.push('🐢 慢答 ' + s.r.slow + ' 次');
        if (s.r && s.r.hard) bits.push('🧩 难题');
        if (s.r && s.r.wrong) bits.push('❌ 答错 ' + s.r.wrong + ' 次');
        var badge = el('span', 'cnt-badge', bits.join(' · ') +
          (s.pass ? ' · 已连对 ' + s.pass + '/' + SPOT_CFG.passNeed : ''));
        badge.title = '首次进入 ' + fmtDate(s.at) + '，最近触发 ' + fmtDate(s.last);
        sub.appendChild(badge);
        $('[data-act="row-go"]', row).addEventListener('click', function () {
          beginSet([q], gidFull(q) + ' 抽查重练', 'practice');
        });
        $('[data-act="row-del"]', row).addEventListener('click', function () {
          delete db.spot[q.key]; save(); paint(); paintNav();
        });
        body.appendChild(row);
      });
    }
    bGo.addEventListener('click', function () {
      var qs = poolQs();
      if (!qs.length) { toast('池子是空的'); return; }
      var pick = qs.slice();
      for (var i = pick.length - 1; i > 0; i--) {   /* Fisher-Yates 洗牌 */
        var j = Math.floor(Math.random() * (i + 1));
        var t = pick[i]; pick[i] = pick[j]; pick[j] = t;
      }
      pick = pick.slice(0, SPOT_CFG.drawN);
      beginSet(pick, '抽查练习（' + pick.length + ' 题 · 随机）', 'practice', true);
    });
    bClear.textContent = '清空抽查池';
    bClear.addEventListener('click', function () {
      if (!poolQs().length) return;
      showModal('清空抽查池？', '待抽查列表将清空（错题本不受影响）。', '清空', function () {
        db.spot = {}; save(); paint(); paintNav(); toast('抽查池已清空');
      });
    });
    paint();
    return node;
  }

  /* ---------------- 我的笔记（只看写过笔记的题，可就地改） ---------------- */
  function viewNotes() {
    var node = cloneTpl('tpl-list');
    $('#listTitle', node).textContent = '我的笔记';
    var desc = $('#listDesc', node);
    var body = $('#listBody', node);
    var ops = $('#listOps', node);
    var filter = 'all';

    function fmt(t) {
      var d = new Date(t || Date.now());
      return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
        ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    }
    function allQs() {
      return Object.keys(db.notes)
        .filter(function (k) { return noteHasContent(db.notes[k]); })
        .sort(function (a, b) {
          return (db.notes[b].up || db.notes[b].at || 0) - (db.notes[a].up || db.notes[a].at || 0);
        })
        .map(function (k) { return QMAP[k]; })
        .filter(Boolean);
    }

    /* 操作区：重练 / 打印带笔记的清单 / 清空 */
    ops.innerHTML = '';
    var bPrac = el('button', 'btn btn-primary', '重练有笔记的题');
    var bPrint = el('button', 'btn', '🖨 打印笔记');
    var bClear = el('button', 'btn', '清空全部笔记');
    bClear.style.color = 'var(--bad)';
    ops.appendChild(bPrac); ops.appendChild(bPrint); ops.appendChild(bClear);

    function paint() {
      body.innerHTML = '';
      var all = allQs();
      var qs = all.filter(function (q) { return filter === 'all' || q.t === filter; });
      desc.textContent = '共 ' + all.length + ' 道题写了笔记，按最近修改排序。' +
        '答题时题卡下方就是笔记框，答错会自动展开；笔记跟着题目走，任何模式做到同一题都能看到，' +
        '备份/恢复也会一起带走。';
      if (!qs.length) {
        body.appendChild(el('div', 'empty', all.length
          ? '该题型下没有笔记'
          : '还没有笔记。答题时在题卡下方点「写笔记」记一笔，下次做到这题会自动显示 📝'));
        return;
      }
      qs.forEach(function (q) {
        var n = db.notes[q.key];
        var row = el('div', 'row note-row');
        var tag = el('span', 'tag', typeName(q.t));
        tag.className = typeTagClass(q.t);
        row.appendChild(tag);

        var grow = el('div', 'grow');
        grow.appendChild(el('div', 'qtext', gidFull(q) + ' · ' + q.q));
        var txt = el('div', 'qsub note-text', n.t || '');
        if (!n.t) txt.classList.add('hidden');
        grow.appendChild(txt);
        /* 选项备注：逐条列出（A：… / B：…），可在答题页的选项后继续改 */
        var on = n.o || {};
        Object.keys(on).sort().forEach(function (L) {
          grow.appendChild(el('div', 'opt-note', L + '：' + on[L]));
        });
        grow.appendChild(el('div', 'note-when', '更新于 ' + fmt(n.up || n.at)));
        row.appendChild(grow);

        var bGo = el('button', 'btn btn-sm btn-ghost', '去答题');
        bGo.addEventListener('click', function () {
          beginSet([q], gidFull(q) + ' 笔记题重练', 'practice');
        });
        var editing = false, ta = null;
        var bEdit = el('button', 'btn btn-sm btn-ghost', '编辑');
        bEdit.addEventListener('click', function () {
          if (!editing) {
            editing = true;
            ta = document.createElement('textarea');
            ta.className = 'note-inline';
            ta.spellcheck = false;
            ta.value = n.t || '';
            txt.classList.add('hidden');
            grow.insertBefore(ta, txt);
            ta.focus();
            ta.setSelectionRange(ta.value.length, ta.value.length);
            bEdit.textContent = '保存';
            bEdit.classList.remove('btn-ghost');
            bEdit.classList.add('btn-primary');
            return;
          }
          setNote(q, ta.value);   /* 空文本清整题笔记，选项备注由 setNote 内部保留 */
          toast(noteHasContent(db.notes[q.key]) ? '笔记已保存' : '笔记已清空');
          paint();
        });
        var bDel = el('button', 'btn btn-sm btn-ghost', '删除');
        bDel.addEventListener('click', function () {
          showModal('删除这条笔记？', gidFull(q) + ' 的笔记内容将被清空（题目本身不受影响）。', '删除', function () {
            delete db.notes[q.key];
            save(); paint();
            toast('笔记已删除');
          });
        });
        row.appendChild(bGo); row.appendChild(bEdit); row.appendChild(bDel);
        body.appendChild(row);
      });
    }

    var filterRow = el('div', 'filter-row');
    [['all', '全部'], ['single', '单选'], ['multi', '多选'], ['judge', '判断']].forEach(function (f) {
      var b = el('button', 'fbtn' + (f[0] === 'all' ? ' on' : ''), f[1]);
      b.addEventListener('click', function () {
        filter = f[0];
        $all('.fbtn', filterRow).forEach(function (x) { x.classList.toggle('on', x === b); });
        paint();
      });
      filterRow.appendChild(b);
    });
    $('.panel', node).insertBefore(filterRow, body);

    bPrac.addEventListener('click', function () {
      var qs = allQs().filter(function (q) { return filter === 'all' || q.t === filter; });
      if (!qs.length) { toast('还没有笔记'); return; }
      beginSet(qs, '笔记重练（' + qs.length + ' 题）', 'practice');
    });
    bPrint.addEventListener('click', function () {
      var qs = allQs().filter(function (q) { return filter === 'all' || q.t === filter; });
      if (!qs.length) { toast('还没有笔记'); return; }
      var rows = qs.map(function (q) {
        var n = db.notes[q.key] || {};
        var c = correctOf(q);
        var on = n.o || {};
        var optHtml = Object.keys(on).sort().map(function (L) {
          return '<p style="margin:2px 0 2px 14px;color:#1e40af">· ' + L + '：' + escHtml(on[L]) + '</p>';
        }).join('');
        return '<div style="border-bottom:1px dashed #ccc;padding:10px 0;page-break-inside:avoid">' +
          '<p style="margin:0 0 4px;font-weight:bold">#' + q.n + ' [' + typeName(q.t) + '] ' + escHtml(q.q) + '</p>' +
          '<p style="margin:2px 0;color:#0f7a3d">原卷答案：' + escHtml(c || '未收录') + '</p>' +
          (n.t ? '<p style="margin:2px 0;color:#1e40af">📝 笔记：' + escHtml(n.t) + '</p>' : '') +
          (optHtml ? '<p style="margin:2px 0;color:#1e40af">📝 选项备注：</p>' + optHtml : '') +
          '</div>';
      }).join('');
      var w = window.open('', '_blank');
      if (!w) { toast('浏览器拦截了弹窗，请允许弹窗后重试'); return; }
      w.document.write('<!DOCTYPE html><html><head><meta charset="utf-8"><title>我的笔记</title></head>' +
        '<body style="font-family:\'Microsoft YaHei\',sans-serif;font-size:12pt;line-height:1.7;max-width:800px;margin:0 auto">' +
        '<h2>我的笔记（' + qs.length + ' 题）· 人工智能系统集成 · 理论题库</h2>' + rows + '</body></html>');
      w.document.close();
      w.focus();
      setTimeout(function () { w.print(); }, 300);
    });
    bClear.addEventListener('click', function () {
      var n = allQs().length;
      if (!n) return;
      showModal('清空全部笔记？', '共 ' + n + ' 条笔记将被删除，该操作不可撤销（建议先「备份全部进度」）。', '清空', function () {
        db.notes = {};
        save(); paint();
        toast('已清空全部笔记');
      });
    });

    paint();
    return node;
  }

  /* ---------------- 练习回顾：查看某一次练习的错题 ---------------- */
  function viewReview() {
    var node = cloneTpl('tpl-list');
    var h = reviewH || {};
    $('#listTitle', node).textContent = '练习回顾';
    var desc = $('#listDesc', node);
    var body = $('#listBody', node);
    var d = new Date(h.at || Date.now());
    var dateStr = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
      ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
    desc.textContent = h.label || ((h.pid && BY_ID[h.pid] ? BY_ID[h.pid].title : '混合练习') + ' · ' +
      (h.mod ? modLabel(h.mod) : '混合') + ' · ' + (h.mode === 'exam' ? '考试' : '练习') + ' · ' +
      dateStr + ' · 得分 ' + h.score + '/' + (h.total || 100) + ' · 用时 ' + fmtUsed(h.used || 0) +
      (h.random ? ' · 随机' : ''));
    var keys = wrongKeysOf(h);

    var ops = el('div', 'filter-row');
    var b1 = el('button', 'btn btn-sm btn-primary', '重练本次错题（' + keys.length + ' 道）');
    b1.addEventListener('click', function () {
      if (!keys.length) { toast('这次没有错题'); return; }
      beginSet(keys.map(function (k) { return QMAP[k]; }).filter(Boolean), '练习回顾 · 错题重练', 'practice');
    });
    var b2 = el('button', 'btn btn-sm btn-ghost', '← 返回错题本');
    b2.addEventListener('click', function () { route = 'wrong'; render(); });
    ops.appendChild(b1); ops.appendChild(b2);
    $('.panel', node).insertBefore(ops, body);

    if (!keys.length) {
      body.appendChild(el('div', 'empty', '这次练习全对，没有错题 🎉'));
      return node;
    }
    keys.forEach(function (k) {
      var q = QMAP[k];
      if (!q) return;
      var row = cloneTpl('tpl-row');
      var tag = $('.tag', row);
      tag.textContent = typeName(q.t);
      tag.className = typeTagClass(q.t);
      $('.qtext', row).textContent = gidFull(q) + ' · ' + q.q;
      var c = correctOf(q);
      var subR = $('.qsub', row);
      subR.textContent = c ? ('原卷答案：' + c.split('').join(' ')) : '答案未收录';
      /* 回顾里也带累计次数：同一次错题里，哪些是反复错的能直接看出来 */
      var cntR = wrongCnt(q);
      if (cntR) {
        subR.appendChild(el('span', 'cnt-badge' + (cntR >= 3 ? ' hot' : ''), '错 ' + cntR + ' 次'));
      }
      $('[data-act="row-go"]', row).textContent = '重练';
      $('[data-act="row-go"]', row).addEventListener('click', function () {
        beginSet([q], gidFull(q), 'practice');
      });
      $('[data-act="row-del"]', row).textContent = '移除';
      $('[data-act="row-del"]', row).addEventListener('click', function () {
        if (db.wrong[k]) { delete db.wrong[k]; db.wrongGone[k] = Date.now(); save(); paintNav(); }   /* v3.16.0 顶栏计数同步；v3.32.0 写墓碑 */
        toast('已移出错题本');
      });
      body.appendChild(row);
    });
    return node;
  }

  /* ---------------- history ---------------- */
  function viewHistory() {
    var node = cloneTpl('tpl-history');
    var list = $('#hisList', node);
    var items = db.history.slice().reverse();
    $('#hisDesc', node).textContent = '共 ' + items.length + ' 条记录，保存在本机浏览器；换浏览器或清缓存会丢，可先导出备份。';
    if (!items.length) list.appendChild(el('div', 'empty', '还没有记录，做一套卷子就会自动保存 🎯'));
    items.forEach(function (h) {
      var total = h.total || 100;
      var pct = total ? Math.round(h.score / total * 100) : 0;
      var row = cloneTpl('tpl-his-row');
      $('.his-score b', row).textContent = h.score + '/' + total;
      $('.his-score span', row).textContent = '得分';
      var d = new Date(h.at);
      var dateStr = d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) +
        ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
      $('.his-title', row).textContent = h.label || ((h.pid && BY_ID[h.pid] ? BY_ID[h.pid].title : '混合练习') +
        ' · ' + (h.mod ? modLabel(h.mod) : '混合') + ' · ' + (h.mode === 'exam' ? '考试' : '练习'));
      var meta = dateStr + ' · 用时 ' + fmtUsed(h.used || 0);
      if (h.random) meta += ' · 随机';
      if (!h.snap) meta += ' · 旧记录(改答案后不重算)';
      $('.his-meta', row).textContent = meta;
      var b = $('.his-pct', row);
      b.textContent = pct + '%';
      b.className = 'ans-badge ' + (pct >= 80 ? 'ok' : pct >= 60 ? 'mid' : 'bad') + ' his-pct';
      var rv = $('[data-act="his-review"]', row);
      if (h.snap) {
        rv.classList.remove('hidden');
        rv.textContent = '本次错题 ' + wrongKeysOf(h).length + ' 道 →';
        rv.addEventListener('click', function () { reviewH = h; route = 'review'; render(); });
      }
      list.appendChild(row);
    });
    $('[data-act="his-clear"]', node).addEventListener('click', function () {
      if (!db.history.length) { toast('还没有记录'); return; }
      showModal('清空学习记录？', '只清除这份记录列表，不影响各卷作答进度、错题本和收藏。', '清空', function () {
        db.history = []; save(); render(); toast('记录已清空');
      });
    });
    $('[data-act="his-export"]', node).addEventListener('click', function () {
      if (!db.history.length) { toast('还没有记录'); return; }
      var blob = new Blob([JSON.stringify(db.history, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '学习记录.json';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    });
    return node;
  }

  /* ---------------- 正确率统计（按题型 / 知识点） ---------------- */
  function statData() {
    var byType = { single: [0, 0], multi: [0, 0], judge: [0, 0] };
    var byKp = {};
    var wrongKs = {};
    db.history.forEach(function (h) {
      if (!h.snap) return;
      Object.keys(h.snap).forEach(function (k) {
        var q = QMAP[k];
        if (!q) return;
        var ok = h.snap[k] === correctOf(q);
        var c = byType[q.t]; c[0] += ok ? 1 : 0; c[1]++;
        if (q.kp) {
          var kc = byKp[q.kp] || (byKp[q.kp] = [0, 0]);
          kc[0] += ok ? 1 : 0; kc[1]++;
        }
        if (!ok) wrongKs[q.key] = true;
      });
    });
    return { byType: byType, byKp: byKp, wrongCount: Object.keys(wrongKs).length };
  }

  function statRowHtml(name, ok, total) {
    var pct = total ? Math.round(ok / total * 100) : 0;
    var color = pct >= 80 ? 'var(--ok)' : pct >= 60 ? 'var(--warn)' : 'var(--bad)';
    return '<div class="stat-row"><span class="stat-name">' + escHtml(name) + '</span>' +
      '<span class="stat-bar"><i style="width:' + pct + '%;background:' + color + '"></i></span>' +
      '<b style="color:' + color + '">' + pct + '%</b>' +
      '<span class="stat-n">' + ok + '/' + total + ' 题</span></div>';
  }

  function viewStats() {
    var d = statData();
    var node = cloneTpl('tpl-panel-view');
    $('h2', node).textContent = '正确率统计';
    var totalN = d.byType.single[1] + d.byType.multi[1] + d.byType.judge[1];
    var okN = d.byType.single[0] + d.byType.multi[0] + d.byType.judge[0];
    $('.desc', node).innerHTML = '基于全部学习记录（含答题快照）按当前答案计算。累计作答 <b>' + totalN +
      '</b> 次，答对 <b>' + okN + '</b> 次，总体正确率 <b>' + (totalN ? Math.round(okN / totalN * 100) : 0) +
      '%</b>；涉及 <b>' + d.wrongCount + '</b> 道答错过的题（可在错题本重练）。';

    var box = $('#statsBody', node);

    /* ---- 最近 7 天：按天汇总学习记录里的作答量与正确率，柱形小图 ---- */
    var days = [];
    var day0 = new Date(); day0.setHours(0, 0, 0, 0);
    for (var di = 6; di >= 0; di--) {
      var s0 = day0.getTime() - di * 86400000;
      var dd = new Date(s0);
      days.push({
        start: s0, end: s0 + 86400000,
        label: di === 0 ? '今天' : (pad2(dd.getMonth() + 1) + '-' + pad2(dd.getDate())),
        n: 0, ok: 0
      });
    }
    var latestAt = 0;
    db.history.forEach(function (h) {
      if (!h.snap || !h.at) return;
      if (h.at > latestAt) latestAt = h.at;
      for (var j = 0; j < 7; j++) {
        if (h.at >= days[j].start && h.at < days[j].end) {
          var keys = Object.keys(h.snap);
          days[j].n += keys.length;
          keys.forEach(function (k) {
            var q = QMAP[k];
            if (q && h.snap[k] === correctOf(q)) days[j].ok++;
          });
          break;
        }
      }
    });
    box.appendChild(el('h3', null, '最近 7 天'));
    var weekN = days.reduce(function (a, d) { return a + d.n; }, 0);
    var weekOk = days.reduce(function (a, d) { return a + d.ok; }, 0);
    var maxN = Math.max.apply(null, days.map(function (d) { return d.n; }).concat([1]));
    var chart = '<div class="trend-chart">' + days.map(function (d) {
      var pct = d.n ? Math.round(d.ok / d.n * 100) : null;
      var color = pct == null ? 'var(--line)' : (pct >= 80 ? 'var(--ok)' : pct >= 60 ? 'var(--warn)' : 'var(--bad)');
      var h = d.n ? Math.max(6, Math.round(d.n / maxN * 88)) : 0;
      return '<div class="trend-col" title="' + d.label + ' 作答 ' + d.n + ' 题' +
        (pct == null ? '' : '，正确率 ' + pct + '%') + '">' +
        '<span class="trend-val">' + (d.n || '') + '</span>' +
        '<i class="trend-bar" style="height:' + h + '%;background:' + (d.n ? color : 'var(--line)') + '"></i>' +
        '<span class="trend-lb">' + d.label + '</span></div>';
    }).join('') + '</div>';
    var trendWrap = el('div', 'stat-block');
    trendWrap.innerHTML = chart;
    box.appendChild(trendWrap);
    var trendSum = el('p', 'desc');
    trendSum.innerHTML = weekN
      ? '最近 7 天共作答 <b>' + weekN + '</b> 题，答对 <b>' + weekOk + '</b> 题，平均正确率 <b>' +
        Math.round(weekOk / weekN * 100) + '%</b>' +
        (latestAt ? '；最近一次作答：' + (function (d) {
          return pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
        })(new Date(latestAt)) : '') + '。'
      : '最近 7 天还没有作答记录，去练一组就会出现在这里。';
    box.appendChild(trendSum);

    box.appendChild(el('h3', null, '按题型'));
    var wrap = el('div', 'stat-block');
    wrap.innerHTML = [['single', '单选题'], ['multi', '多选题'], ['judge', '判断题']].map(function (x) {
      var c = d.byType[x[0]];
      return statRowHtml(x[1], c[0], c[1]);
    }).join('');
    box.appendChild(wrap);

    box.appendChild(el('h3', null, '按知识点（错误率高的在前）'));
    var kps = Object.keys(d.byKp).map(function (k) {
      return { name: k, ok: d.byKp[k][0], total: d.byKp[k][1] };
    }).filter(function (x) { return x.total >= 3; })
      .sort(function (a, b) { return (a.ok / a.total) - (b.ok / b.total) || b.total - a.total; });
    if (!kps.length) {
      box.appendChild(el('div', 'empty', '还没有足够的数据（作答几次后这里会显示各知识点的正确率）'));
    } else {
      var kwrap = el('div', 'stat-block');
      kwrap.innerHTML = kps.map(function (x) { return statRowHtml(x.name, x.ok, x.total); }).join('');
      box.appendChild(kwrap);
      var hint = el('p', 'desc', '共统计 ' + kps.length + ' 个知识点（至少作答 3 次才显示）。正确率低的知识点建议优先复习，可在「自定义题库训练」中针对练习。');
      hint.style.marginTop = '10px';
      box.appendChild(hint);
    }
    return node;
  }

  /* ---------------- key management ---------------- */
  function keyText(pid) {
    var p = BY_ID[pid];
    var lines = p.questions.map(function (q) {
      var c = correctOf(q);
      return q.n + ' ' + (c || '?');
    });
    return lines.join('\n');
  }

  function viewKey() {
    var dn = deviceName();
    var node = cloneTpl('tpl-key');
    var sel = $('#keyPaper', node);
    var ta = $('#keyText', node);
    $('#dbDevice', node).textContent = '本设备名称：' + dn + '（恢复别人的备份时，其中的错题会合并进本机错题本并标注来源）';

    // 动态生成卷别选项（单题库模式下只有一个「理论题库」）
    sel.innerHTML = '';
    PAPERS.forEach(function (p) {
      var op = document.createElement('option');
      op.value = p.id;
      op.textContent = p.title + '（' + p.questions.length + ' 题）';
      sel.appendChild(op);
    });

    function refresh() {
      var pid = sel.value;
      ta.value = keyText(pid);
      var ov = db.overrides[pid] || {};
      var n = Object.keys(ov).length;
      $('#keyStat', node).textContent = n ? ('本卷已修改 ' + n + ' 题') : '本卷使用默认答案';
    }
    sel.addEventListener('change', refresh);

    $('[data-act="key-load"]', node).addEventListener('click', refresh);
    $('[data-act="key-reset"]', node).addEventListener('click', function () {
      var pid = sel.value;
      showModal('恢复默认答案？', '将清除你在「' + (BY_ID[pid] ? BY_ID[pid].title : pid) + '」手动修改的答案。', '恢复', function () {
        delete db.overrides[pid]; save(); refresh(); toast('已恢复默认答案');
      });
    });
    $('[data-act="key-apply"]', node).addEventListener('click', function () {
      var pid = sel.value;
      var raw = ta.value.replace(/[，、；;]/g, '\n');
      var count = 0, bad = 0;
      var ov = db.overrides[pid] = db.overrides[pid] || {};
      var base = KEY[pid] || {};
      raw.split(/\r?\n/).forEach(function (line) {
        var t = line.trim();
        if (!t) return;
        /* 允许题号带卷前缀（如 T12 / T#12）；前缀与当前选的卷不符＝无效行，避免跨卷抄错 */
        var m = t.match(/^([A-Za-z])?#?(\d{1,4})\s*[\.:：\-]?\s*([A-Ha-h]+)$/) || t.match(/^([A-Za-z])?#?(\d{1,4})\s+([A-Ha-h\s]+)$/);
        if (!m) { bad++; return; }
        if (m[1] && m[1].toUpperCase() !== pid) { bad++; return; }
        var no = parseInt(m[2], 10);
        var ans = sortedLetters(m[3].replace(/\s/g, ''));
        var p = BY_ID[pid];
        if (!p || !p.questions.some(function (q) { return q.n === no; })) { bad++; return; }
        if (!ans) { bad++; return; }
        if (ans === sortedLetters(base[no] || '')) delete ov[no];
        else { ov[no] = ans; count++; }
      });
      // 按新答案重算有快照的历史记录得分
      var rescored = 0;
      db.history.forEach(function (h) {
        if (!h.snap) return;
        var keys = Object.keys(h.snap).filter(function (k) { return /^\w#\d+$/.test(k); });
        if (!keys.length) return;
        /* 模拟考快照跨两卷（T 66 + S 44），不能按 h.pid 过滤，按 key 前缀各自取题；
           只有快照里含本次改的卷才重算，避免无关记录被白改一遍 */
        if (!keys.some(function (k) { return k.split('#')[0] === pid; })) return;
        var ok = 0, total = 0, wsum = 0, wtot = 0;
        keys.forEach(function (k) {
          var m = /^(\w)#(\d+)$/.exec(k);
          var kp = m[1], kn = parseInt(m[2], 10);
          var qq = QMAP[kp + '#' + kn];
          var w = qq ? (TYPE_SCORE[qq.t] || 1) : 1;
          var hit = correctOf({ pid: kp, n: kn }) === h.snap[k];
          total++; if (hit) ok++;
          wtot += w; if (hit) wsum += w;
        });
        /* 模拟考历史是配分制（满分 100），按题数重算会把它拉回 110 分口径 */
        if (h.weighted) { h.score = round1(wsum); h.total = round1(wtot); }
        else { h.score = ok; h.total = total; }
        rescored++;
      });
      save();
      $('#keyStat', node).textContent = '本卷已修改 ' + Object.keys(ov).length + ' 题';
      toast('已更新 ' + count + ' 题' + (bad ? '，' + bad + ' 行无法识别' : '') + (rescored ? '，已重算 ' + rescored + ' 条历史成绩' : ''));
      if (lastResult && route === 'result') render();
    });
    $('[data-act="key-export"]', node).addEventListener('click', function () {
      var out = {};
      PAPERS.forEach(function (p) {
        out[p.id] = {};
        p.questions.forEach(function (q) { out[p.id][q.n] = correctOf(q); });
      });
      var blob = new Blob([JSON.stringify(out, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = '答案导出.json';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
    });
    $('[data-act="db-export"]', node).addEventListener('click', exportAllBackup);
    $('[data-act="db-import"]', node).addEventListener('click', function () {
      var inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = '.json,application/json';
      inp.addEventListener('change', function () {
        var f = inp.files && inp.files[0];
        if (!f) return;
        var rd = new FileReader();
        rd.onload = function () {
          var data;
          try { data = JSON.parse(String(rd.result)); } catch (e) { toast('文件解析失败，请检查 JSON 格式'); return; }
          if (!data || typeof data !== 'object') { toast('这不是有效的进度备份文件'); return; }
          /* v3.7 外壳格式（backupVer:2）；兼容旧版裸 db 备份 */
          var pack = (data.backupVer === 2 && data.db && typeof data.db === 'object')
            ? data : { deviceName: '', exportedAt: 0, db: data };
          var d = pack.db || {};
          if (!d.papers || !d.history) { toast('这不是有效的进度备份文件'); return; }
          var srcName = pack.deviceName || '备份文件';
          /* 恢复前先给用户看清这份备份是谁、什么时候导的、里面有什么，防止拿旧备份覆盖新进度 */
          function relWhen(t) {
            var d = new Date(t);
            var base = pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()) + ' ' + pad2(d.getHours()) + ':' + pad2(d.getMinutes());
            var diff = Date.now() - t;
            if (diff < 0) return base;
            if (diff < 3600e3) return Math.max(1, Math.round(diff / 60e3)) + ' 分钟前（' + base + '）';
            if (diff < 86400e3) return Math.round(diff / 3600e3) + ' 小时前（' + base + '）';
            return Math.round(diff / 86400e3) + ' 天前（' + base + '）';
          }
          var whenTxt = pack.exportedAt ? relWhen(pack.exportedAt) : '未知（旧版备份未带导出时间）';
          var wN = Object.keys(d.wrong || {}).length;
          var fN = Object.keys(d.fav || {}).length;
          var nN = Object.keys(d.notes || {}).filter(function (k) {
            var e = d.notes[k]; return e && (e.t || (e.o && Object.keys(e.o).length));
          }).length;
          var hasUndoneBk = !!((d.temp && Object.keys(d.temp.answers || {}).length) ||
            Object.keys(d.papers || {}).some(function (pid) {
              var p = d.papers[pid];
              return p && p.sessions && Object.keys(p.sessions).some(function (m) {
                var ms = p.sessions[m];
                return ms && !ms.done && ms.order && Object.keys(ms.answers || {}).length;
              });
            }));
          var localNew = 0;
          db.history.forEach(function (h) { if (h.at > localNew) localNew = h.at; });
          var staleWarn = (pack.exportedAt && localNew > pack.exportedAt)
            ? '<b style="color:var(--bad)">注意：本机已有比这份备份更新的作答记录（最近一次 ' + relWhen(localNew) +
              '），恢复会把这些更新内容覆盖掉。</b><br>' : '';
          showModal('恢复备份？',
            '来自「<b>' + escHtml(srcName) + '</b>」的备份，导出于 ' + escHtml(whenTxt) + '。<br>' +
            '内容：学习记录 ' + (d.history || []).length + ' 条、错题 ' + wN + ' 道、收藏 ' + fN +
            ' 题、笔记 ' + nN + ' 条' + (hasUndoneBk ? '、含未交卷进度' : '') + '。<br>' + staleWarn +
            '作答进度、收藏、历史记录、答案修改将覆盖为备份内容；' +
            '错题本为<b>合并</b>：备份里的错题逐道加入（标记为来自「' + escHtml(srcName) + '」的备份错题），当前已有错题全部保留、不覆盖。' +
            '笔记同样<b>合并</b>：同一题以备份里的笔记为准，本机其他笔记保留。',
            '合并恢复', function () {
              var curName = deviceName();
              var added = 0;
              var bw = d.wrong || {};
              Object.keys(bw).forEach(function (k) {
                if (db.wrongDone[k]) return;   /* v3.33.0 本机已订正归档：不因为备份里还是错的就拽回待订正 */
                if (!db.wrong[k]) {
                  var e = bw[k] || {};
                  /* cnt/last 一起带过来：合并后的错题次数是两台设备加起来看，不重置成 1 */
                  db.wrong[k] = {
                    pid: e.pid, n: e.n, at: e.at || Date.now(),
                    cnt: e.cnt || 1, last: e.last || e.at || Date.now(),
                    src: srcName, srcAt: pack.exportedAt || 0
                  };
                  delete db.wrongGone[k];   /* 备份里有这道错题：撤掉本地墓碑，允许它重新出现 */
                  added++;
                }
              });
              var st = d.settings || {};
              st.deviceName = curName; /* 设备身份保持本机的，不跟备份走 */
              st.theme = theme();      /* 外观同理：夜间/日间跟机器走，换台设备不强行改人家的亮暗 */
              /* 笔记合并：备份里有的题以备份内容为准，本机独有（备份里没有）的笔记保留 */
              var mergedNotes = db.notes || {};
              var noteIn = 0;
              Object.keys(d.notes || {}).forEach(function (k) {
                var e = d.notes[k];
                if (!e || !e.t) return;
                if (!mergedNotes[k]) noteIn++;
                mergedNotes[k] = e;
              });
              /* 已订正次数底账：本机与备份同题取较大值（两台各错 1 次算 1 次，不虚增） */
              var mergedFixed = db.wrongFixed || {};
              Object.keys(d.wrongFixed || {}).forEach(function (k) {
                var bk = d.wrongFixed[k], mk = mergedFixed[k];
                if (bk && (!mk || (bk.c || 0) > (mk.c || 0))) mergedFixed[k] = bk;
              });
              /* v3.33.0 已订正档案：备份里有、本机待订正列表里没有的，按题合并；
                 同题两边都有取较大次数（保「错过几次」这笔账不被小值覆盖） */
              var mergedDone = db.wrongDone || {};
              Object.keys(d.wrongDone || {}).forEach(function (k) {
                if (db.wrong[k]) return;                 /* 本机正在待订正：以本机为准 */
                var be = d.wrongDone[k] || {}, me = mergedDone[k];
                if (!me) { mergedDone[k] = be; return; }
                mergedDone[k] = {
                  pid: me.pid || be.pid, n: me.n || be.n,
                  at: Math.min(me.at || 0, be.at || 0) || be.at || me.at,
                  last: Math.max(me.last || 0, be.last || 0),
                  cnt: Math.max(me.cnt || 1, be.cnt || 1),
                  fixAt: Math.max(me.fixAt || 0, be.fixAt || 0),
                  fixN: (me.fixN || 0) + (be.fixN || 0)
                };
              });
              /* 抽查池：备份里有、本机没有的加进来（v3.24.0） */
              var mergedSpot = db.spot || {};
              Object.keys(d.spot || {}).forEach(function (k) {
                if (!mergedSpot[k]) mergedSpot[k] = d.spot[k];
              });
              db = {
                papers: d.papers || {}, wrong: db.wrong, fav: d.fav || {},
                wrongFixed: mergedFixed,
                wrongDone: mergedDone,
                wrongGone: db.wrongGone || {},
                notes: mergedNotes,
                spot: mergedSpot,
                overrides: d.overrides || {}, history: d.history || [], settings: st
              };
              if (d.temp) db.temp = d.temp;
              memOnly = false;
              migrateWrongDone();   /* 旧备份可能带着「答对但仍在待订正」的题：按新规则归档 */
              healWrong();
              save();
              applyTheme();       /* 备份里若带 theme 已被本机值覆盖，这里重新落到 DOM */
              paintThemeBtn();
              lastResult = null;
              route = 'home';
              render();
              var hasUndone = false;
              Object.keys(db.papers).forEach(function (pid) {
                var st2 = db.papers[pid];
                if (st2.sessions) Object.keys(st2.sessions).forEach(function (m) {
                  var ms = st2.sessions[m];
                  if (ms && !ms.done && ms.order && Object.keys(st2.answers || {}).length) hasUndone = true;
                });
              });
              if (db.temp && Object.keys(db.temp.answers || {}).length) hasUndone = true;
              toast('进度已恢复（' + db.history.length + ' 条学习记录' +
                (hasUndone ? '，含未交卷进度，回首页点「继续」接着答' : '') +
                '），错题合并新增 ' + added + ' 道（来自「' + srcName + '」）' +
                (noteIn ? '，笔记新增 ' + noteIn + ' 条' : '') + '，当前共 ' + noteCount() + ' 条笔记');
            });
        };
        rd.readAsText(f, 'utf-8');
      });
      inp.click();
    });
    $('[data-act="key-reset-all"]', node).addEventListener('click', function () {
      showModal('重置全部进度？', '将清空题库的作答记录、错题本、收藏、笔记与历史成绩（答案修改也会清除）。', '全部清空', function () {
        db.papers = {}; db.wrong = {}; db.wrongFixed = {}; db.wrongGone = {}; db.wrongDone = {}; db.fav = {}; db.notes = {}; db.history = []; db.overrides = {}; db.spot = {};
        save(); lastResult = null; refresh(); toast('已重置');
      });
    });
    $('[data-act="key-import"]', node).addEventListener('click', function () {
      var inp = document.createElement('input');
      inp.type = 'file';
      inp.accept = '.json,application/json';
      inp.addEventListener('change', function () {
        var f = inp.files && inp.files[0];
        if (!f) return;
        var rd = new FileReader();
        rd.onload = function () {
          try {
            var data = JSON.parse(String(rd.result));
            var n = 0;
            Object.keys(data).forEach(function (pid) {
              if (!BY_ID[pid]) return;
              db.overrides[pid] = db.overrides[pid] || {};
              Object.keys(data[pid]).forEach(function (no) {
                var ans = sortedLetters(String(data[pid][no]));
                if (ans) { db.overrides[pid][no] = ans; n++; }
              });
            });
            save(); refresh(); toast('已导入 ' + n + ' 条答案');
          } catch (e) { toast('文件解析失败，请检查 JSON 格式'); }
        };
        rd.readAsText(f, 'utf-8');
      });
      inp.click();
    });

    refresh();
    return node;
  }

  /* ---------------- keyboard ---------------- */
  document.addEventListener('keydown', function (e) {
    if (route !== 'quiz' || !sess) return;
    var tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    /* Ctrl/Alt/Win+字母是系统与浏览器快捷键（复制、收藏等），不拦截 */
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    /* 弹窗（交卷确认、三选弹窗等）打开时不响应选项快捷键 */
    if ($('.modal-mask')) return;
    var k = String(e.key || '').toUpperCase();
    /* v3.16.0 改版：字母键不再选选项（误触率高），改为 W/S、A/D 翻题；
       选项只认数字键 1–9：多选题按同一个数字＝取消勾选该选项（走 choose 的 pending 切换），
       按到不存在的选项序号直接忽略——不 preventDefault、不弹提示，等于没按 */
    if (k.length === 1 && k >= '1' && k <= '9') {
      var qi = k.charCodeAt(0) - 49;
      var qd = cur();
      if (qi >= qd.o.length) return;   /* 没有这个选项：无反应 */
      e.preventDefault();
      var dbts = $all('#qOpts .opt');
      if (dbts[qi]) dbts[qi].click();
    } else if (k === 'W' || k === 'A') {
      /* v3.16.0 W/A ＝ 上一题（W=up、A=left 的游戏习惯位） */
      e.preventDefault();
      var pb = $('[data-act="prev"]');
      if (pb) pb.click();
    } else if (k === 'S' || k === 'D') {
      /* v3.16.0 S/D ＝ 下一题 */
      e.preventDefault();
      var nb = $('[data-act="next"]');
      if (nb) nb.click();
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      var nb2 = $('[data-act="next"]');
      if (nb2) nb2.click();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      var pb2 = $('[data-act="prev"]');
      if (pb2) pb2.click();
    } else if (e.key === 'Enter') {
      if ($('.modal-mask')) return;
      /* 多选题勾完按回车＝「确认作答」；已判分的题回车＝下一题 */
      var cm = $('[data-act="confirm-multi"]');
      e.preventDefault();
      if (cm && !cm.classList.contains('hidden')) { cm.click(); return; }
      /* v3.11.6 判分后回车＝下一题：原先会直接弹「确认交卷？（还有 N 题未作答）」，
         刚判完分顺手回车就误触交卷，练习节奏被打断 */
      var qe = cur();
      if (sess.mode === 'practice' && sess.answers[akey(qe)]) {
        var nb3 = $('[data-act="next"]');
        if (nb3) nb3.click();
        return;
      }
      confirmSubmit();
    }
  });

  /* ---------------- top nav ---------------- */
  $all('.top-link').forEach(function (b) {
    b.addEventListener('click', function () {
      var nav = b.getAttribute('data-nav');
      /* 顶栏里的非导航按钮（夜间模式）自己绑事件，这里直接放行，别落到末尾的 render() */
      if (!nav) return;
      if (nav === 'home') {
        if (route === 'quiz' && sess && !sess.done) {
          /* 一条题都没答也要落断点：模拟考/随机的题组、限时、配分口径全靠 db.temp 才能续上 */
          persistPos();
          if (Object.keys(sess.answers).length) {
            showModal('回到首页？', '本次作答进度会保存，稍后可继续。', '回到首页', function () {
              sess = null; route = 'home'; render();
            }, '继续答题');
            return;
          }
          sess = null; route = 'home'; render();
          return;
        }
        sess = null;
        route = 'home';
      } else if (nav === 'wrong') { route = 'wrong'; }
      else if (nav === 'spot') { route = 'spot'; }
      else if (nav === 'notes') { route = 'notes'; }
      else if (nav === 'key') { route = 'key'; }
      render();
    });
  });

  document.addEventListener('click', function (e) {
    var side = document.getElementById('sideCard');
    if (!side || !side.classList.contains('open')) return;
    if (side.contains(e.target)) return;
    if (e.target.closest && e.target.closest('[data-act="toggle-card"]')) return;
    side.classList.remove('open');
  });

  /* 夜间模式开关：按钮在 #app 外，render() 不会重建它，所以只绑一次 */
  (function () {
    var tb = document.getElementById('btnTheme');
    if (tb) tb.addEventListener('click', cycleTheme);
  })();

  window.addEventListener('beforeunload', function () { if (sess) persistPos(); });
  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'hidden' && sess) persistPos();
  });

  /* ---------------- boot ---------------- */
  applyLayoutAttr();
  applyTheme();      /* head 里的内联脚本已经设过一次（防闪白），这里按同一取值再对一遍 */
  paintThemeBtn();
  if (!PAPERS.length) {
    app.appendChild(el('div', 'empty', '题库数据未加载，请检查 data/questions.js 是否存在'));
  } else {
    render();
  }
})();
