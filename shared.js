/* 업무 D-day 관리 — 메시지 공통 모듈 (관리자 화면 · 작업자 화면 · 메일 발송기가 함께 사용)
 * 브라우저: <script src="shared.js"> → window.DD
 * Node    : vm 으로 읽어 globalThis.DD
 */
(function (root) {
  'use strict';

  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const ddLabel = d => d === null || d === undefined || d === '' ? '-' : d > 0 ? 'D-' + d : d === 0 ? 'D-DAY' : 'D+' + (-d);
  const kindLabel = d => d > 0 ? '마감 ' + d + '일 전' : d === 0 ? '오늘 마감' : '마감 ' + (-d) + '일 경과';
  const KIND_REQUEST = '업무 요청';
  /** 보고 글 줄바꿈 정리: "1. … 2. … 3. …" 처럼 한 줄로 이어 쓴 번호 목록을 번호마다 줄을 바꿔 보여 줌 */
  function lines(s) {
    let t = String(s == null ? '' : s).replace(/\r\n?/g, '\n');
    const nums = (t.match(/(?:^|\s)(\d{1,2})[.)](?=\s)/g) || []).map(x => parseInt(x.trim(), 10));
    if (nums.indexOf(1) >= 0 && nums.indexOf(2) >= 0) t = t.replace(/[ \t]+(?=\d{1,2}[.)][ \t])/g, '\n');
    if ((t.match(/[①-⑳]/g) || []).length >= 2) t = t.replace(/[ \t]+(?=[①-⑳])/g, '\n');
    if ((t.match(/(?:^|\s)[-•·▶▷○●□■]\s/g) || []).length >= 2) t = t.replace(/[ \t]+(?=[-•▶▷○●□■][ \t])/g, '\n');
    return t;
  }

  /** 한국 시간 기준 오늘 yyyy-MM-dd */
  function todayKst(now) {
    const d = new Date((now || Date.now()) + 9 * 3600000);
    return d.toISOString().slice(0, 10);
  }
  function nowKst(now) {
    const d = new Date((now || Date.now()) + 9 * 3600000);
    return d.toISOString().slice(0, 16).replace('T', ' ');
  }
  function diffDays(a, b) {
    const pa = String(a).split('-').map(Number), pb = String(b).split('-').map(Number);
    return Math.round((Date.UTC(pb[0], pb[1] - 1, pb[2]) - Date.UTC(pa[0], pa[1] - 1, pa[2])) / 86400000);
  }
  function addDays(ymd, n) {
    const p = String(ymd).split('-').map(Number);
    return new Date(Date.UTC(p[0], p[1] - 1, p[2] + n)).toISOString().slice(0, 10);
  }
  /** timestamptz(ISO) → 한국 시간 'yyyy-MM-dd HH:mm' */
  function fmtTs(iso) {
    if (!iso) return '';
    const t = Date.parse(iso);
    return isNaN(t) ? '' : nowKst(t);
  }
  /** datetime-local 값(한국 시간) → ISO(UTC) */
  function kstInputToIso(v) {
    const m = String(v || '').match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/);
    if (!m) return null;
    return new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4] - 9, +m[5])).toISOString();
  }
  function isoToKstInput(iso) { return fmtTs(iso).replace(' ', 'T'); }

  function cleanBase(u) {
    u = String(u || '').trim().split('?')[0].split('#')[0];
    if (!u) return '';
    u = u.replace(/(index|report)\.html$/, '');
    return u.endsWith('/') ? u : u + '/';
  }
  function reportUrl(base, token) { return base && token ? cleanBase(base) + 'report.html?r=' + token : ''; }

  /** 메시지 변수 — 작업자(w) 기준.  t.workers = [{name, progress, status, token}] */
  function vars(t, w, kind, base) {
    w = w || { name: '', progress: 0, status: '-' };
    const ws = t.workers || [];
    return {
      '담당자': w.name || '', '업무명': t.title || '', '업무내용': t.desc || '',
      '마감일': t.due || '-', '마감예상일': w.expected || t.expected || '미입력',
      '디데이': ddLabel(t.dday), '진행률': (w.progress || 0) + '%', '상태': w.status || '-', '구분': kind,
      '전체진행률': (t.progress || 0) + '%', '작업자목록': ws.map(x => x.name).join(', ') || (w.name || ''),
      '보고링크': t.id ? reportUrl(base, w.token) : '', '앱주소': cleanBase(base)
    };
  }
  function fill(tpl, v) { return String(tpl || '').replace(/\{([^{}]+)\}/g, (m, k) => (k in v ? v[k] : m)); }

  function mailHtml(text, rows, url, label) {
    let h = '<div style="font-family:\'Malgun Gothic\',sans-serif;max-width:600px;font-size:14px;line-height:1.7;color:#222">' +
      '<div style="border-left:4px solid #2563eb;padding:4px 14px">' + esc(text).replace(/\n/g, '<br>') + '</div>';
    if (rows) h += '<table style="border-collapse:collapse;margin-top:12px;font-size:13px">' +
      rows.map(r => '<tr><td style="padding:5px 12px 5px 0;color:#666;vertical-align:top">' + esc(r[0]) + '</td><td style="padding:5px 0"><b>' + esc(r[1]) + '</b></td></tr>').join('') + '</table>';
    if (url) h += '<p style="margin-top:20px"><a href="' + esc(url) + '" style="background:#2563eb;color:#fff;padding:10px 20px;border-radius:6px;text-decoration:none;font-weight:bold">' +
      esc(label || '업무 현황 보기') + '</a></p>';
    return h + '</div>';
  }

  /** 작업자에게 보내는 메일 (custom: {subject, body} 가 있으면 우선) */
  function buildMsg(t, w, kind, cfg, base, custom) {
    const v = vars(t, w, kind, base);
    const subject = fill((custom && custom.subject) || cfg.mailSubject, v);
    const body = fill((custom && custom.body) || cfg.mailBody, v);
    const url = v['보고링크'];
    let html = mailHtml(body, null, url, '진행 현황 보고하기');
    const ss = (t.subtasks || []).filter(x => !x.who || x.who === (w && w.name));
    if (ss.length) html = html.replace(/<\/div>$/, '<p style="margin:16px 0 6px;font-size:13px;color:#666">📋 체크리스트 (' + ss.filter(x => x.status === '완료').length + '/' + ss.length + ' 완료)</p><table style="border-collapse:collapse;font-size:13px">' +
      ss.map(x => '<tr><td style="padding:4px 10px 4px 0">' + (x.status === '완료' ? '✅' : '⬜') + ' ' + esc(x.title) + '</td><td style="padding:4px 0;color:#666">' +
        (x.status !== '완료' && x.due ? x.due + ' (' + ddLabel(x.dday) + ')' : '') + '</td></tr>').join('') + '</table></div>');
    return { subject: subject, body: body, url: url, html: html };
  }

  /** 카톡 안내문.  scope: 작업자 ID | 'all'.  mode: auto | request | check */
  function shareText(t, scope, mode, cfg, base) {
    const kind = mode === 'request' ? KIND_REQUEST : mode === 'check' ? '진행 확인 요청'
      : (t.status === '완료' ? '완료 확인' : t.dday === null ? '진행 확인 요청' : kindLabel(t.dday));
    const workers = t.workers.map(w => ({ id: w.id, name: w.name, phone: w.phone, email: w.email, status: w.status, progress: w.progress || 0, link: reportUrl(base, w.token) }));
    const extra = { due: t.due, dday: t.dday, progress: t.progress || 0, base: cleanBase(base) };
    if (scope === 'all' || (!scope && t.workers.length > 1)) {
      const v = vars(t, t.workers[0], kind, base);
      v['작업자별링크'] = t.workers.filter(w => w.status !== '완료').map(w => '· ' + w.name + ': ' + reportUrl(base, w.token)).join('\n') || '(모두 완료)';
      return Object.assign({ scope: 'all', kind: kind, text: fill(cfg.chatGroupText, v), link: '', workers: workers, title: t.title }, extra);
    }
    const w = t.workers.filter(x => x.id === scope)[0] || t.workers[0];
    return Object.assign({ scope: w.id, kind: kind, text: fill(cfg.chatText, vars(t, w, kind, base)), link: reportUrl(base, w.token), workers: workers,
      title: t.title, name: w.name, phone: w.phone }, extra);
  }

  function teamLine(t) {
    return (t.workers || []).map(w => w.name + ' ' + w.progress + '%' + (w.status === '완료' ? '✓' : '')).join(' · ');
  }

  /** 관리자: 진행 보고 알림 */
  function reportAdminMail(t, w, p, base) {
    const ws = t.workers || [];
    const doneCnt = ws.filter(x => x.status === '완료').length;
    return {
      subject: '[진행보고] ' + t.title + ' — ' + w.name + ' (' + p.progress + '%' + (p.status === '완료' ? ' 완료' : '') + ')',
      html: mailHtml(lines(p.content), [
        ['업무', t.title], ['보고자', w.name], ['내 진행률', p.prev + '% → ' + p.progress + '%'], ['상태', p.status],
        ['전체 진행률', t.progress + '% (완료 ' + doneCnt + '/' + ws.length + '명)'],
        ['마감일', t.due + ' (' + ddLabel(t.dday) + ')'], ['마감예상일', p.expected || w.expected || '미입력']
      ].concat(ws.length > 1 ? [['작업자 현황', teamLine(t)]] : []), cleanBase(base), '관리자 페이지 열기')
        .replace(/<\/div>$/, (p.photoUrls && p.photoUrls.length ? '<p style="margin:14px 0 6px;font-size:13px;color:#666">📷 첨부 사진 ' + p.photoUrls.length + '장 (누르면 원본)</p><div>' +
          p.photoUrls.map(u => '<a href="' + esc(u) + '" target="_blank"><img src="' + esc(u) + '" width="120" height="120" style="width:120px;height:120px;object-fit:cover;border-radius:8px;border:1px solid #ddd;margin:0 6px 6px 0" alt="첨부 사진"></a>').join('') + '</div>' : '') + '</div>')
    };
  }

  /** 관리자: 업무 완료 알림 */
  function completeAdminMail(t, p, base, today) {
    const ws = t.workers || [];
    return {
      subject: '[업무완료] ' + t.title + ' — ' + ws.map(w => w.name).join(', '),
      html: mailHtml(p.note || '업무가 완료되었습니다.', [
        ['업무', t.title], ['작업자', ws.map(w => w.name + (w.doneDate ? ' (' + String(w.doneDate).slice(5) + ' 완료)' : '')).join(', ')],
        ['마감일', t.due], ['완료일', t.doneDate || today],
        ['마감 대비', t.dday >= 0 ? t.dday + '일 앞당겨 완료' : (-t.dday) + '일 지연 완료']
      ], cleanBase(base), '관리자 페이지 열기')
    };
  }

  /** 관리자: 매일 요약.  d = {over, soon, risk: [{title,due,expected,progress,dday,team}]} */
  function digestMail(d, p, base, today) {
    const over = d.over || [], soon = d.soon || [], risk = d.risk || [], manual = p.manual || [];
    if (!over.length && !soon.length && !risk.length && !p.queued && !manual.length) return null;
    const td = 'padding:6px;border-bottom:1px solid #eee;vertical-align:top';
    const block = (title, list, color) => !list.length ? '' :
      '<h3 style="margin:18px 0 6px;color:' + color + ';font-size:15px">' + title + ' (' + list.length + '건)</h3>' +
      '<table style="border-collapse:collapse;width:100%;font-size:13px">' +
      list.map(t => '<tr><td style="' + td + ';width:64px;font-weight:bold;color:' + color + '">' + ddLabel(t.dday) +
        '</td><td style="' + td + '">' + esc(t.title) + '</td><td style="' + td + '">' + esc(t.team || '').replace(/ · /g, '<br>') +
        '</td><td style="' + td + '">마감 ' + t.due + (t.expected ? '<br>예상 ' + t.expected : '') +
        '</td><td style="' + td + '">전체 ' + t.progress + '%</td></tr>').join('') + '</table>';
    const manualBlock = !manual.length ? '' :
      '<h3 style="margin:18px 0 6px;color:#0f766e;font-size:15px">💬 카톡으로 직접 안내 필요 — 이메일 없는 작업자 (' + manual.length + '명)</h3>' +
      '<ul style="font-size:13px">' + manual.map(m => '<li>' + esc(m.name) + ' — ' + esc(m.title) + ' (' + esc(m.dday) + ')</li>').join('') +
      '</ul><p style="font-size:12px;color:#666">관리자 페이지 업무 현황에서 [카톡] 버튼으로 안내문을 복사해 보내세요.</p>';
    const url = cleanBase(base);
    return {
      subject: '[업무현황] ' + today + ' 요약',
      html: '<div style="font-family:sans-serif;max-width:780px">' +
        '<h2 style="font-size:18px">업무 현황 요약 · ' + today + '</h2>' +
        '<p style="color:#555">오늘 작업자 알림 메일 발송: <b>' + (p.queued || 0) + '명</b></p>' + manualBlock +
        block('⚠ 마감 경과', over.slice().sort((a, b) => a.dday - b.dday), '#c0392b') +
        block('⏰ 마감 임박 (D-3 이내)', soon.slice().sort((a, b) => a.dday - b.dday), '#d35400') +
        block('△ 지연 위험 (마감예상일 > 마감일)', risk, '#8e44ad') +
        (url ? '<p style="margin-top:20px"><a href="' + url + '">관리자 페이지 열기</a></p>' : '') + '</div>'
    };
  }

  function portalUrl(base, token) { return base && token ? cleanBase(base) + 'my.html?p=' + token : ''; }
  /** 담당자 페이지 안내 메일.  p = {name, token, open, tasks:[{title,due,dday,progress}]} */
  function portalMail(p, base) {
    const url = portalUrl(base, p.token), list = p.tasks || [];
    const rows = list.slice(0, 15).map(t => [ddLabel(t.dday) + ' · ' + t.title, '마감 ' + t.due + ' · 내 진행률 ' + t.progress + '%']);
    return {
      subject: '[업무알림] ' + p.name + '님의 담당 업무 페이지 안내',
      html: mailHtml(p.name + '님, 안녕하세요.\n\n담당하신 업무를 한곳에서 확인하고 진행 상황을 보고할 수 있는 개인 페이지를 안내드립니다.\n' +
        '아래 [내 업무 보기] 버튼을 눌러 접속하세요. (휴대폰 홈 화면이나 즐겨찾기에 추가해 두면 편리합니다)\n\n' +
        '현재 진행 중인 업무: ' + (p.open || 0) + '건' + (list.length > 15 ? ' (아래는 앞 15건)' : ''), rows.length ? rows : null, url, '내 업무 보기')
    };
  }
  /** 카카오톡: 담당자 페이지 카드 */
  function kakaoPortal(p, base) {
    const url = portalUrl(base, p.token), ln = { mobileWebUrl: url, webUrl: url };
    return {
      objectType: 'feed',
      content: { title: p.name + '님의 담당 업무', description: '진행 중 ' + (p.open || 0) + '건' + (p.soon ? ' · 마감 임박 ' + p.soon + '건' : '') + (p.over ? ' · 마감 경과 ' + p.over + '건' : '') + ' — 눌러서 확인·보고',
        imageUrl: cleanBase(base) + 'kakao-card.png', imageWidth: 800, imageHeight: 400, link: ln },
      buttons: [{ title: '내 업무 보기', link: ln }]
    };
  }

  /** 메일 대기열 1건 → {subject, html, toName, title, kind, mode} (보낼 것이 없으면 skip:true) */
  function renderQueued(q, cfg, base, today) {
    const p = q.payload || {};
    const t = q.task, w = q.worker;
    switch (q.kind) {
      case 'report_admin': {
        const m = reportAdminMail(t, w, p, base);
        return Object.assign(m, { toName: '관리자', title: t.title, kind: '관리자알림', mode: '대기열' });
      }
      case 'complete_admin': {
        const m = completeAdminMail(t, p, base, today);
        return Object.assign(m, { toName: '관리자', title: t.title, kind: '완료보고', mode: '자동' });
      }
      case 'portal': {
        const m = portalMail(p, base);
        return Object.assign(m, { toName: p.name || '', title: '담당자 페이지 안내', kind: '담당자 페이지', mode: '수동' });
      }
      case 'digest': {
        const m = digestMail(q.digest || {}, p, base, today);
        return m ? Object.assign(m, { toName: '관리자', title: '업무현황 요약', kind: '요약', mode: '자동' })
                 : { skip: true, toName: '관리자', title: '업무현황 요약', kind: '요약', mode: '자동' };
      }
      case 'custom': {
        const bt = { id: '', title: p.subject || '예약 알림', dday: null, progress: 0, status: '-', workers: [] };
        const m = buildMsg(bt, { name: p.name || '', progress: 0, status: '-' }, p.kind || '예약 알림', cfg, base, p);
        return { subject: m.subject, html: m.html, toName: p.name || '', title: bt.title, kind: p.kind || '예약 알림', mode: '예약' };
      }
      default: {          // remind | manual | reserve | test
        if (!t || !w) throw new Error('업무 또는 작업자가 삭제되었습니다.');
        const kind = q.kind === 'test' ? (t.dday === null ? '진행 확인' : kindLabel(t.dday)) : (p.kind || kindLabel(t.dday));
        const custom = q.kind === 'reserve' ? { subject: p.subject, body: p.body } : null;
        const m = buildMsg(t, w, kind, cfg, base, custom);
        return {
          subject: ((q.kind === 'test' || t.isTest) && m.subject.indexOf('[테스트]') < 0 ? '[테스트] ' : '') + m.subject, html: m.html, toName: w.name, title: t.title,
          kind: q.kind === 'test' || t.isTest ? '테스트' : kind,
          mode: q.kind === 'remind' ? '자동' : q.kind === 'reserve' ? '예약' : '수동'
        };
      }
    }
  }


  /** 즉시 발송 상태 → {state:'ok'|'warn'|'info'|'ng', text} */
  function fastMailState(st) {
    if (!st.hasToken) return { state: 'info', text: '미사용 — GitHub 예약 실행에만 의존 (실제로는 최대 1시간 지연될 수 있음). 알림 설정 하단에서 토큰 등록' };
    if (!st.pgNet) return { state: 'ng', text: '토큰은 있지만 pg_net 확장이 꺼져 있음 — Supabase › Database › Extensions › pg_net 켜기' };
    if (st.pgCron === false || st.cronJob === false) return { state: 'warn', text: '저장 즉시 깨우기만 동작 — 1분 점검 작업이 없음. supabase/upgrade-fast-mail.sql 을 SQL Editor 에서 실행하세요' };
    const c = st.lastDispatchCode;
    if (c === 401 || c === 403) return { state: 'ng', text: '토큰 오류(' + c + ') — 토큰이 만료됐거나 권한(Actions: Read and write)이 없습니다. 새 토큰을 등록하세요' };
    if (c === 404) return { state: 'ng', text: '저장소를 찾을 수 없음(404) — 저장소 이름 또는 토큰의 저장소 선택을 확인하세요' };
    if (c && (c < 200 || c >= 300)) return { state: 'warn', text: '최근 깨우기 실패(' + c + ') ' + (st.lastDispatchErr || '') };
    return { state: 'ok', text: '사용 중 — 1분마다 확인, 보낼 메일이 있으면 바로 발송기 실행' + (st.lastDispatch ? ' · 최근 깨움 ' + st.lastDispatch + (c ? ' (정상)' : ' (응답 대기)') : '') };
  }


  /** 카카오톡 공유 메시지 (Kakao.Share.sendDefault 에 넣을 객체 목록 — 여러 개면 나눠 보냄)
   *  d = shareText() 결과.  개인: 카드 + [진행 보고하기] 버튼 / 단체: 작업자별 이름 목록(각자 링크, 3명씩) */
  function kakaoTemplates(d) {
    const ln = u => ({ mobileWebUrl: u, webUrl: u });
    const dd = ddLabel(d.dday), img = d.base ? d.base + 'kakao-card.png' : '';
    const head = '[' + d.kind + '] ' + d.title;
    const card = w => ({
      objectType: 'feed',
      content: Object.assign({ title: head, description: w.name + '님 · 마감 ' + d.due + ' (' + dd + ') · 내 진행률 ' + w.progress + '%', link: ln(w.link) },
        img ? { imageUrl: img, imageWidth: 800, imageHeight: 400 } : {}),
      buttons: [{ title: '진행 보고하기', link: ln(w.link) }]
    });
    if (d.scope !== 'all') {
      const w = d.workers.filter(x => x.id === d.scope)[0];
      return w && w.link ? [card(w)] : [];
    }
    const todo = d.workers.filter(w => w.status !== '완료' && w.link);
    if (!todo.length) return [];
    if (todo.length === 1) return [card(todo[0])];
    const parts = Math.ceil(todo.length / 3), out = [];
    let i = 0;
    for (let p = 0; p < parts; p++) {                       // 고르게 나눔 (예: 7명 → 3·2·2)
      const size = Math.floor(todo.length / parts) + (p < todo.length % parts ? 1 : 0);
      const grp = todo.slice(i, i + size); i += size;
      out.push({
        objectType: 'list',
        headerTitle: (head + ' · 마감 ' + d.due + ' (' + dd + ')' + (parts > 1 ? ' (' + (p + 1) + '/' + parts + ')' : '')).slice(0, 200),
        headerLink: ln(d.base + 'report.html'),
        contents: grp.map(item)
      });
    }
    return out;
    function item(w) {
      return { title: w.name + '님 — 눌러서 보고하기', description: '내 진행률 ' + w.progress + '% · ' + w.status, link: ln(w.link) };
    }
  }


  /** 보고 사진 주소 (Supabase Storage 공개 주소) */
  function photoUrl(path, supa) {
    if (/^(https?:|blob:|data:)/.test(path)) return path;
    supa = supa || (typeof window !== 'undefined' && window.APP_CONFIG && window.APP_CONFIG.SUPABASE_URL) || '';
    return String(supa).replace(/\/+$/, '') + '/storage/v1/object/public/report-photos/' + path;
  }
  /** 사진 썸네일 (작은 …_t.jpg 사용, 없으면 원본) — 누르면 원본 새 창.  deleted: 보관 기간 지나 지운 장수 */
  function photoThumbs(photos, supa, size, deleted) {
    size = size || 64;
    let h = '';
    if (photos && photos.length) h += '<div class="pthumbs" style="display:flex;flex-wrap:wrap;gap:6px;margin-top:8px">' + photos.map((p, i) => {
      const u = esc(photoUrl(p, supa)), tu = esc(photoUrl(String(p).replace(/\.(jpg|png|webp)$/, '_t.$1'), supa));
      return '<a href="' + u + '" target="_blank" rel="noopener" title="사진 ' + (i + 1) + ' 크게 보기"><img src="' + tu + '" data-full="' + u + '" onerror="if(this.dataset.full&&this.src!==this.dataset.full){this.src=this.dataset.full}" loading="lazy" alt="사진 ' + (i + 1) +
        '" style="width:' + size + 'px;height:' + size + 'px;object-fit:cover;border-radius:8px;border:1px solid #e4e7ec;display:block;background:#f2f4f7"></a>';
    }).join('') + '</div>';
    if (deleted) h += '<div style="margin-top:6px;font-size:12px;color:#98a2b3">📷 사진 ' + deleted + '장 · 보관 기간이 지나 삭제됨</div>';
    return h;
  }

  /** 'YYYY-MM-DD HH:mm' → {d:'26.11.07', t:'14:30'} */
  function shortTs(at) {
    const m = String(at || '').match(/^\d{2}(\d{2})-(\d{2})-(\d{2})[ T](\d{2}:\d{2})/);
    return m ? { d: m[1] + '.' + m[2] + '.' + m[3], t: m[4] } : { d: String(at || ''), t: '' };
  }
  const RLOG_CSS = '.rlog{width:100%;border-collapse:separate;border-spacing:0;font-size:14px;border:1px solid #e4e7ec;border-radius:12px;overflow:hidden;background:#fff}' +
    '.rlog th{background:#f9fafb;color:#667085;font-size:12px;font-weight:600;text-align:left;padding:8px 12px;border-bottom:1px solid #e4e7ec}' +
    '.rlog td{padding:11px 12px;border-bottom:1px solid #eef0f3;vertical-align:top;text-align:left}' +
    '.rlog tr:last-child td{border-bottom:0}' +
    '.rlog td.when{width:78px;white-space:nowrap;background:#fbfcfe;border-right:1px solid #eef0f3}' +
    '.rlog td.when b{display:block;font-size:13.5px;color:#101828;font-variant-numeric:tabular-nums;letter-spacing:-.01em}' +
    '.rlog td.when span{font-size:12.5px;color:#667085;font-variant-numeric:tabular-nums}' +
    '.rlog td.when i{display:block;font-style:normal;font-size:11px;color:#98a2b3;margin-top:4px}' +
    '.rlog tr.mine td.when{box-shadow:inset 3px 0 0 #1f4fd8}' +
    '.rlog .meta{display:flex;flex-wrap:wrap;align-items:center;gap:6px;font-size:12.5px;color:#667085;margin-bottom:5px}' +
    '.rlog .who{font-weight:700;color:#101828}' +
    '.rlog .pg{font-weight:700;color:#101828;font-variant-numeric:tabular-nums}' +
    '.rlog .up{color:#027a48;font-weight:600}.rlog .dn{color:#b42318;font-weight:600}' +
    '.rlog .mbar{display:inline-block;width:54px;height:6px;border-radius:3px;background:#eef0f3;overflow:hidden;vertical-align:middle}' +
    '.rlog .mbar>i{display:block;height:100%;background:#1f4fd8}.rlog .mbar>i.ok{background:#12b76a}' +
    '.rlog .st{padding:1px 8px;border-radius:999px;font-size:11.5px;font-weight:600;background:#eef0f3;color:#344054}' +
    '.rlog .st.s-진행중{background:#eaf0ff;color:#1f4fd8}.rlog .st.s-완료{background:#e7f8ef;color:#027a48}.rlog .st.s-보류{background:#fff4e5;color:#b54708}' +
    '.rlog .txt{white-space:pre-wrap;word-break:break-word;line-height:1.55;color:#101828}' +
    '.rlog-bar{display:flex;align-items:center;gap:8px;margin:0 0 8px;flex-wrap:wrap}.rlog-bar .cnt{font-size:12.5px;color:#667085}' +
    '.rlog-bar button{border:1px solid #e4e7ec;background:#fff;border-radius:999px;padding:4px 11px;font-size:12.5px;cursor:pointer;color:#344054}' +
    '.rlog-bar button.on{background:#101828;border-color:#101828;color:#fff}' +
    '.rlog-wrap.only-mine tr:not(.mine){display:none}' +
    '.rlog-wrap.fold tr.more{display:none}' +
    '.rlog .edited{font-size:11px;color:#98a2b3;border:1px solid #e4e7ec;border-radius:99px;padding:0 7px}' +
    '.rlog .rl-edit{margin-left:auto;border:1px solid #c7d4fb;background:#fff;color:#1f4fd8;border-radius:8px;padding:3px 9px;font-size:12px;font-weight:600;cursor:pointer;font-family:inherit}' +
    '.rlog-more{display:block;width:100%;margin-top:8px;border:1px dashed #d0d5dd;background:#fff;border-radius:10px;padding:9px;font-size:13px;color:#344054;cursor:pointer}';
  /** 진행 보고 기록 표 (최신순).  opts: {me: 내 이름, multi: 작업자 여러 명, fold: 처음에 보일 건수} */
  function reportLog(reports, opts) {
    opts = opts || {};
    const list = reports || [];
    if (typeof document !== 'undefined' && !document.getElementById('rlog-css')) {
      const st = document.createElement('style'); st.id = 'rlog-css'; st.textContent = RLOG_CSS; document.head.appendChild(st);
    }
    if (!list.length) return '<div class="rlog-empty" style="color:#667085;font-size:13px;padding:6px 2px">아직 보고 기록이 없습니다.</div>';
    const fold = opts.fold || 0, mineCnt = opts.me ? list.filter(r => r.owner === opts.me).length : 0;
    const rows = list.map((r, i) => {
      const ts = shortTs(r.at), delta = (r.progress || 0) - (r.prevProgress || 0);
      const dTxt = delta > 0 ? '<span class="up">▲' + delta + '%p</span>' : delta < 0 ? '<span class="dn">▼' + (-delta) + '%p</span>' : '';
      const cls = [opts.me && r.owner === opts.me ? 'mine' : '', fold && i >= fold ? 'more' : ''].join(' ').trim();
      return '<tr' + (cls ? ' class="' + cls + '"' : '') + '><td class="when"><b>' + esc(ts.d) + '</b><span>' + esc(ts.t) + '</span><i>' + (list.length - i) + '회차</i></td><td>' +
        '<div class="meta">' + (opts.multi ? '<span class="who">' + esc(r.owner) + '</span>' : '') +
        '<span class="pg">' + (r.prevProgress || 0) + '% → ' + (r.progress || 0) + '%</span>' + dTxt +
        '<span class="mbar"><i class="' + (r.status === '완료' ? 'ok' : '') + '" style="width:' + Math.max(0, Math.min(100, r.progress || 0)) + '%"></i></span>' +
        '<span class="st s-' + esc(r.status) + '">' + esc(r.status) + '</span>' +
        (r.expected ? '<span>예상 ' + esc(String(r.expected).slice(2).replace(/-/g, '.')) + '</span>' : '') +
        (r.editedAt ? '<span class="edited" title="' + esc(r.editedAt) + ' 수정">수정됨</span>' : '') +
        (opts.editable && r.mine && r.id ? '<button type="button" class="rl-edit" data-edit="' + esc(r.id) + '">✏️ 수정</button>' : '') + '</div>' +
        '<div class="txt">' + esc(lines(r.content)) + '</div>' + (r.subs && r.subs.length ? '<div style="margin-top:6px;font-size:12.5px;color:#475467">📋 ' + r.subs.map(x => (x.progress === 100 ? '☑ ' : x.prev === 100 ? '☐ ' : '') + esc(x.title) + (x.progress === 100 ? ' <b>완료</b>' : x.prev === 100 ? ' 완료 취소' : ' ' + x.prev + '→<b>' + x.progress + '%</b>')).join(' · ') + '</div>' : '') + photoThumbs(r.photos, opts.supa, 0, r.photosDeleted) + '</td></tr>';
    }).join('');
    const bar = '<div class="rlog-bar"><span class="cnt">총 <b>' + list.length + '</b>건 · 최신순</span>' +
      (opts.multi && mineCnt ? '<span style="flex:1"></span><button type="button" class="on" onclick="var w=this.closest(\'.rlog-wrap\');w.classList.remove(\'only-mine\');this.className=\'on\';this.nextSibling.className=\'\'">전체</button><button type="button" onclick="var w=this.closest(\'.rlog-wrap\');w.classList.add(\'only-mine\');this.className=\'on\';this.previousSibling.className=\'\'">내 보고 (' + mineCnt + ')</button>' : '') + '</div>';
    const more = fold && list.length > fold ? '<button type="button" class="rlog-more" onclick="var w=this.closest(\'.rlog-wrap\');w.classList.remove(\'fold\');this.remove()">이전 기록 ' + (list.length - fold) + '건 더 보기</button>' : '';
    return '<div class="rlog-wrap' + (fold && list.length > fold ? ' fold' : '') + '">' + bar +
      '<table class="rlog"><thead><tr><th>일시</th><th>진행 현황</th></tr></thead><tbody>' + rows + '</tbody></table>' + more + '</div>';
  }

  root.DD = {
    esc, lines, ddLabel, kindLabel, KIND_REQUEST, todayKst, nowKst, diffDays, addDays, fmtTs, kstInputToIso, isoToKstInput,
    cleanBase, reportUrl, portalUrl, photoUrl, photoThumbs, portalMail, kakaoPortal, fastMailState, kakaoTemplates, shortTs, reportLog, vars, fill, mailHtml, buildMsg, shareText, reportAdminMail, completeAdminMail, digestMail, renderQueued
  };
})(typeof window !== 'undefined' ? window : globalThis);
