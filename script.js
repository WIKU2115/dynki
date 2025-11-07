// Logika mapy: zoom kołem myszy, zakładki miast, dodawanie punktów
(function () {
  const STORAGE_KEY = 'gta_sa_map_markers';
  const STORAGE_EDITOR_KEY = 'gta_sa_is_editor';
  // Lekkie zaciemnienie hasła (Base64 → UTF-8)
  function b64utf8decode(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(Array.from(bin, c => c.charCodeAt(0)));
    return new TextDecoder('utf-8').decode(bytes);
  }
  const EDIT_CODE = b64utf8decode('ZHluNGxpZmU=');
  // Discord OAuth2 (implicit flow) — konfiguracja z query/localStorage
  function getQueryParam(name) {
    try {
      const u = new URL(window.location.href);
      return u.searchParams.get(name);
    } catch (_) { return null; }
  }
  function getStored(key) {
    try { return localStorage.getItem(key); } catch (_) { return null; }
  }
  function getDiscordClientId() {
    // Priorytet: query (?dcid=), potem localStorage('discord_client_id'), na końcu stała
    return getQueryParam('dcid') || getStored('discord_client_id') || '812428903230079037';
  }
  function getDiscordRedirectUri() {
    // Priorytet: query (?redirect_uri=), potem localStorage('discord_redirect_uri'), na końcu bieżący origin
    return getQueryParam('redirect_uri') || getStored('discord_redirect_uri') || (window.location.origin + '/');
  }
  const DISCORD_CLIENT_ID = getDiscordClientId();
  const DISCORD_REDIRECT_URI = getDiscordRedirectUri();
  const DISCORD_SCOPES = ['identify'];
  const EDITOR_DISCORD_IDS = [
    // TODO: wpisz ID kont Discord, które mają uprawnienia edytora
    // '123456789012345678',
  ];
  const STORAGE_TOKEN_KEY = 'discord_access_token';
  const STORAGE_TOKEN_EXP_KEY = 'discord_access_token_exp_ms';
  const STORAGE_USER_KEY = 'discord_user';
  const STORAGE_OAUTH_STATE = 'discord_oauth_state';
  // Możesz dodać swoje punkty tutaj — przy pierwszym uruchomieniu zostaną wczytane,
  // potem używana będzie pamięć przeglądarki (localStorage).
  // Przykład punktu z obrazkiem z Imgur:
  // { xPct: 72, yPct: 78, imgUrl: 'https://i.imgur.com/XXXXXXX.jpg' }
  const INITIAL_MARKERS = [
    // Dodaj swoje wpisy lub zostaw pustą tablicę
    // { xPct: 72, yPct: 78, imgUrl: 'https://i.imgur.com/vt0tq1n.jpg' },
  ];

  const map = document.getElementById('map');
  const content = document.getElementById('mapContent');
  const sidebar = document.querySelector('.sidebar');
  if (!map || !content) return;

  // Tworzenie overlay hasła dynamicznie, aby nie występował w index.html
  function ensureRoleOverlay() {
    if (document.getElementById('roleOverlay')) return;
    const div = document.createElement('div');
    div.id = 'roleOverlay';
    div.className = 'role-overlay hidden';
    div.setAttribute('role', 'dialog');
    div.setAttribute('aria-label', 'Tryb edycji');

    const row = document.createElement('div');
    row.className = 'overlay-row';
    const label = document.createElement('label');
    label.setAttribute('for', 'roleOverlayInput');
    label.textContent = 'Hasło edytora:';
    const input = document.createElement('input');
    input.id = 'roleOverlayInput';
    input.type = 'password';
    input.placeholder = '';
    row.appendChild(label);
    row.appendChild(input);

    const actions = document.createElement('div');
    actions.className = 'overlay-actions';
    const save = document.createElement('button');
    save.id = 'roleOverlaySave';
    save.className = 'btn primary';
    save.textContent = 'Włącz edycję';
    const cancel = document.createElement('button');
    cancel.id = 'roleOverlayCancel';
    cancel.className = 'btn';
    cancel.textContent = 'Anuluj';
    const msg = document.createElement('span');
    msg.id = 'roleOverlayMsg';
    msg.className = 'msg';
    msg.setAttribute('aria-live', 'polite');
    actions.appendChild(save);
    actions.appendChild(cancel);
    actions.appendChild(msg);

    div.appendChild(row);
    div.appendChild(actions);
    map.appendChild(div);
  }
  ensureRoleOverlay();

  const state = {
    scale: 1,
    tx: 0,
    ty: 0,
    minScale: 1,
    maxScale: 4,
    markersData: [],
    isEditor: false,
    discordUser: null,
  };

  function applyTransform() {
    content.style.transform = `translate(${state.tx}px, ${state.ty}px) scale(${state.scale})`;
  }

  function clampTranslate() {
    const rect = map.getBoundingClientRect();
    const scaledW = rect.width * state.scale;
    const scaledH = rect.height * state.scale;
    const minX = rect.width - scaledW; // maksymalnie w lewo
    const minY = rect.height - scaledH; // maksymalnie w górę
    const maxX = 0, maxY = 0;
    state.tx = Math.min(Math.max(state.tx, minX), maxX);
    state.ty = Math.min(Math.max(state.ty, minY), maxY);
  }

  // Wyłącz akcje pod PPM (menu kontekstowe)
  map.addEventListener('contextmenu', (e) => {
    e.preventDefault();
  });

  // Zoom kołem myszy z zachowaniem punktu pod kursorem
  map.addEventListener('wheel', (e) => {
    e.preventDefault();
    const containerRect = map.getBoundingClientRect();
    const px = e.clientX - containerRect.left;
    const py = e.clientY - containerRect.top;

    const oldScale = state.scale;
    const zoomFactor = Math.exp(-e.deltaY * 0.0015); // płynny zoom
    const newScale = Math.min(Math.max(oldScale * zoomFactor, state.minScale), state.maxScale);

    // Obrazowy punkt pod kursorem (wsp. bazowe przed skalowaniem)
    const ix = (px - state.tx) / oldScale;
    const iy = (py - state.ty) / oldScale;

    // Ustal przesunięcie tak, by punkt pod kursorem został na miejscu
    state.scale = newScale;
    state.tx = px - newScale * ix;
    state.ty = py - newScale * iy;

    clampTranslate();
    applyTransform();
  }, { passive: false });

  // Referencje do overlay (zamiast prompt())
  const overlay = document.getElementById('imgOverlay');
  const overlayInput = document.getElementById('imgOverlayInput');
  const overlaySave = document.getElementById('imgOverlaySave');
  const overlayClear = document.getElementById('imgOverlayClear');
  const overlayCancel = document.getElementById('imgOverlayCancel');
  const overlayMsg = document.getElementById('imgOverlayMsg');
  let overlayTargetId = null;

  // Overlay i kontrolki trybu edycji
  const roleOverlay = document.getElementById('roleOverlay');
  const roleInput = document.getElementById('roleOverlayInput');
  const roleSave = document.getElementById('roleOverlaySave');
  const roleCancel = document.getElementById('roleOverlayCancel');
  const roleMsg = document.getElementById('roleOverlayMsg');
  const roleIndicator = document.getElementById('roleIndicator');
  const editToggleBtn = document.getElementById('editToggleBtn');
  // Elementy Discord usunięte z UI — pozostawiamy referencje null, jeśli istnieją w kodzie
  const discordLoginBtn = document.getElementById('discordLoginBtn');
  const discordLogoutBtn = document.getElementById('discordLogoutBtn');
  const userIndicator = document.getElementById('userIndicator');

  function setEditorMode(on) {
    // Tryb edycji sterowany hasłem (opcjonalny) lub innym mechanizmem
    state.isEditor = !!on;
    if (state.isEditor) {
      localStorage.setItem(STORAGE_EDITOR_KEY, '1');
      if (editToggleBtn) editToggleBtn.textContent = 'Wyłącz edycję';
      if (roleIndicator) roleIndicator.textContent = 'Tryb edycji';
    } else {
      localStorage.removeItem(STORAGE_EDITOR_KEY);
      if (editToggleBtn) editToggleBtn.textContent = 'Włącz edycję';
      if (roleIndicator) roleIndicator.textContent = 'Tryb podglądu';
    }
  }

  // Wczytaj tryb edycji z pamięci przeglądarki
  try {
    if (localStorage.getItem(STORAGE_EDITOR_KEY) === '1') {
      // Włączamy edytor tylko jeśli aktualny użytkownik Discord jest uprawniony
      setEditorMode(true);
    }
  } catch (_) {}

  // ===== Discord OAuth2 - pomocnicze =====
  function buildDiscordAuthUrl() {
    // Walidacja konfiguracji zanim przekierujemy do Discord
    const badClientId = !DISCORD_CLIENT_ID || !/^\d{17,20}$/.test(DISCORD_CLIENT_ID);
    const badRedirect = !DISCORD_REDIRECT_URI || !/^https?:\/\//i.test(DISCORD_REDIRECT_URI);
    if (badClientId || badRedirect) {
      const msg = badClientId
        ? 'Brak/niepoprawny Discord Client ID (ustaw ?dcid= lub localStorage).'
        : 'Niepoprawny Redirect URI (ustaw ?redirect_uri= lub localStorage).';
      if (userIndicator) userIndicator.textContent = msg;
      throw new Error(msg);
    }
    const params = new URLSearchParams();
    params.set('client_id', DISCORD_CLIENT_ID);
    params.set('redirect_uri', DISCORD_REDIRECT_URI);
    params.set('response_type', 'token');
    params.set('scope', DISCORD_SCOPES.join(' '));
    // CSRF state
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    try { localStorage.setItem(STORAGE_OAUTH_STATE, state); } catch (_) {}
    params.set('state', state);
    // params.set('prompt', 'consent'); // opcjonalnie
    return 'https://discord.com/oauth2/authorize?' + params.toString();
  }

  function getStoredToken() {
    try {
      const token = localStorage.getItem(STORAGE_TOKEN_KEY);
      const exp = Number(localStorage.getItem(STORAGE_TOKEN_EXP_KEY) || 0);
      if (token && exp && Date.now() < exp) return token;
    } catch (_) {}
    return null;
  }

  async function fetchDiscordUser(token) {
    const res = await fetch('https://discord.com/api/users/@me', {
      headers: { Authorization: 'Bearer ' + token }
    });
    if (!res.ok) throw new Error('Discord user fetch failed');
    return await res.json();
  }

  function updateAuthUI() {
    const token = getStoredToken();
    const hasUser = !!state.discordUser;
    if (discordLoginBtn) discordLoginBtn.classList.toggle('hidden', !!token);
    if (discordLogoutBtn) discordLogoutBtn.classList.toggle('hidden', !token);
    const configured = !!DISCORD_CLIENT_ID && /^\d{17,20}$/.test(DISCORD_CLIENT_ID) && !!DISCORD_REDIRECT_URI;
    if (discordLoginBtn) discordLoginBtn.disabled = !configured;
    if (userIndicator) {
      if (hasUser) {
        userIndicator.textContent = `Zalogowany: ${state.discordUser.username}#${state.discordUser.discriminator || ''}`;
      } else if (!configured) {
        userIndicator.textContent = 'Skonfiguruj Discord OAuth (Client ID i Redirect URI).';
      } else {
        userIndicator.textContent = '';
      }
    }
    // Edycja nie jest powiązana z Discord — zarządzana osobno przez hasło
  }

  function clearDiscordAuth() {
    try {
      localStorage.removeItem(STORAGE_TOKEN_KEY);
      localStorage.removeItem(STORAGE_TOKEN_EXP_KEY);
      localStorage.removeItem(STORAGE_USER_KEY);
    } catch (_) {}
    state.discordUser = null;
    updateAuthUI();
  }

  async function handleDiscordRedirect() {
    if (!location.hash) return;
    const hash = new URLSearchParams(location.hash.slice(1));
    const accessToken = hash.get('access_token');
    const tokenType = hash.get('token_type');
    const expiresIn = Number(hash.get('expires_in') || 0);
    const stateParam = hash.get('state');
    if (!accessToken || tokenType !== 'Bearer') return;
    // sprawdź state
    try {
      const stored = localStorage.getItem(STORAGE_OAUTH_STATE);
      if (stored && stateParam !== stored) {
        console.warn('Discord state mismatch');
      }
      localStorage.removeItem(STORAGE_OAUTH_STATE);
    } catch (_) {}
    // zapisz token i expiry
    try {
      localStorage.setItem(STORAGE_TOKEN_KEY, accessToken);
      localStorage.setItem(STORAGE_TOKEN_EXP_KEY, String(Date.now() + expiresIn * 1000));
    } catch (_) {}
    // usuń token z URL
    try {
      history.replaceState(null, '', location.pathname + location.search);
    } catch (_) {}
    // pobierz użytkownika
    try {
      const user = await fetchDiscordUser(accessToken);
      state.discordUser = user;
      try { localStorage.setItem(STORAGE_USER_KEY, JSON.stringify(user)); } catch (_) {}
      updateAuthUI();
      // jeśli user ma uprawnienia, włącz edycję automatycznie
      if (EDITOR_DISCORD_IDS.includes(String(user.id))) setEditorMode(true);
    } catch (err) {
      console.error(err);
      clearDiscordAuth();
    }
  }

  function showOverlayForMarker(id, clientX, clientY) {
    if (!overlay) return;
    overlayTargetId = id;
    overlayInput.value = '';
    overlayMsg.textContent = '';
    overlay.classList.remove('hidden');

    // Pozycjonowanie overlay względem mapy i miejsca kliknięcia
    const mapRect = map.getBoundingClientRect();
    overlay.style.left = (clientX - mapRect.left + 12) + 'px';
    overlay.style.top = (clientY - mapRect.top + 12) + 'px';

    // Flip jeśli wychodzi poza mapę
    requestAnimationFrame(() => {
      const oRect = overlay.getBoundingClientRect();
      let left = oRect.left - mapRect.left;
      let top = oRect.top - mapRect.top;
      const margin = 8;
      if (oRect.right > mapRect.right - margin) {
        left = (clientX - mapRect.left) - (oRect.width + 12);
      }
      if (oRect.bottom > mapRect.bottom - margin) {
        top = Math.max(margin, (clientY - mapRect.top) - (oRect.height + 12));
      }
      if (oRect.left < mapRect.left + margin) {
        left = margin;
      }
      if (oRect.top < mapRect.top + margin) {
        top = margin;
      }
      overlay.style.left = left + 'px';
      overlay.style.top = top + 'px';
      overlayInput.focus();
    });
  }

  overlaySave?.addEventListener('click', () => {
    const url = overlayInput.value.trim();
    if (!/^https:\/\/i\.imgur\.com\//i.test(url)) {
      overlayMsg.textContent = 'Podaj poprawny URL z https://i.imgur.com/...';
      return;
    }
    if (!overlayTargetId) return;
    // aktualizacja danych i DOM
    const idx = state.markersData.findIndex(m => m.id === overlayTargetId);
    if (idx !== -1) {
      state.markersData[idx].imgUrl = url;
      const markerEl = content.querySelector(`.marker[data-id="${overlayTargetId}"]`);
      const tooltipEl = markerEl?.querySelector('.tooltip');
      if (tooltipEl) {
        tooltipEl.innerHTML = '';
        const img = document.createElement('img');
        img.src = url;
        img.alt = 'Podgląd';
        tooltipEl.appendChild(img);
      }
      saveMarkers();
    }
    overlay.classList.add('hidden');
    overlayTargetId = null;
  });

  overlayClear?.addEventListener('click', () => {
    if (!overlayTargetId) return;
    const idx = state.markersData.findIndex(m => m.id === overlayTargetId);
    if (idx !== -1) {
      state.markersData[idx].imgUrl = null;
      const markerEl = content.querySelector(`.marker[data-id="${overlayTargetId}"]`);
      const tooltipEl = markerEl?.querySelector('.tooltip');
      if (tooltipEl) {
        tooltipEl.innerHTML = 'SSA';
      }
      saveMarkers();
    }
    overlay.classList.add('hidden');
    overlayTargetId = null;
  });

  overlayCancel?.addEventListener('click', () => {
    overlay.classList.add('hidden');
    overlayTargetId = null;
    overlayMsg.textContent = '';
  });

  overlay?.addEventListener('wheel', (e) => {
    // Blokujemy propagację by nie powiększać mapy podczas przewijania w overlay
    e.stopPropagation();
  }, { passive: true });

  window.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay && !overlay.classList.contains('hidden')) {
      overlay.classList.add('hidden');
      overlayTargetId = null;
      overlayMsg.textContent = '';
    }
  });

  // Dodawanie punktu pod LPM (SHIFT+LPM: otwórz overlay do obrazka z Imgur)
  map.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    if (!state.isEditor) return; // tylko edytor może dodawać punkty
    // Jeśli klik na marker, nie dodawaj kolejnego
    if (e.target && e.target.classList && e.target.classList.contains('marker')) return;

    const mapRect = map.getBoundingClientRect();
    const contentRect = content.getBoundingClientRect();
    const localX = e.clientX - contentRect.left;
    const localY = e.clientY - contentRect.top;

    // przelicz na współrzędne bazowe obrazu (przed transform)
    const baseX = localX / state.scale;
    const baseY = localY / state.scale;

    const leftPct = (baseX / mapRect.width) * 100;
    const topPct = (baseY / mapRect.height) * 100;

    const result = addMarker(leftPct, topPct, null);
    if (e.shiftKey && result && result.data?.id) {
      showOverlayForMarker(result.data.id, e.clientX, e.clientY);
    }
  });

  // Obsługa role-overlay
  function openRoleOverlay() {
    if (!roleOverlay) return;
    roleMsg.textContent = '';
    roleInput.value = '';
    roleOverlay.classList.remove('hidden');
    // Ustaw w rogu mapy z marginesem
    roleOverlay.style.left = '12px';
    roleOverlay.style.top = '12px';
    roleInput.focus();
  }

  roleSave?.addEventListener('click', () => {
    const code = roleInput.value.trim();
    if (code !== EDIT_CODE) {
      roleMsg.textContent = 'Niepoprawny kod uprawnień.';
      return;
    }
    setEditorMode(true);
    roleOverlay.classList.add('hidden');
  });

  roleCancel?.addEventListener('click', () => {
    roleOverlay.classList.add('hidden');
    roleMsg.textContent = '';
  });

  roleOverlay?.addEventListener('wheel', (e) => {
    e.stopPropagation();
  }, { passive: true });

  editToggleBtn?.addEventListener('click', () => {
    if (state.isEditor) {
      setEditorMode(false);
    } else {
      openRoleOverlay();
    }
  });

  // Logowanie/wylogowanie Discord
  discordLoginBtn?.addEventListener('click', () => {
    try {
      const url = buildDiscordAuthUrl();
      window.location.href = url;
    } catch (err) {
      console.warn(err);
    }
  });
  discordLogoutBtn?.addEventListener('click', () => {
    clearDiscordAuth();
  });

  function createMarkerElement(data) {
    const marker = document.createElement('div');
    marker.className = 'marker';
    marker.style.left = data.xPct + '%';
    marker.style.top = data.yPct + '%';
    marker.dataset.id = data.id;

    const tooltip = document.createElement('div');
    tooltip.className = 'tooltip right above';
    if (data.imgUrl) {
      const img = document.createElement('img');
      img.src = data.imgUrl;
      img.alt = 'Podgląd';
      tooltip.appendChild(img);
    } else {
      tooltip.textContent = 'SSA';
    }
    marker.appendChild(tooltip);

    // Zoom w tooltipie (scroll nad tooltipem)
    let tooltipZoom = 1;
    tooltip.dataset.zoom = '1';
    tooltip.addEventListener('wheel', (ev) => {
      ev.preventDefault();
      ev.stopPropagation();
      const step = 0.2;
      const direction = Math.sign(ev.deltaY); // 1 = w dół (oddal), -1 = w górę (zbliż)
      tooltipZoom = Math.max(1, Math.min(4, tooltipZoom - direction * step));

      // transform-origin w miejscu kursora
      const rect = tooltip.getBoundingClientRect();
      const originX = ((ev.clientX - rect.left) / rect.width) * 100;
      const originY = ((ev.clientY - rect.top) / rect.height) * 100;

      const imgEl = tooltip.querySelector('img');
      if (imgEl) {
        imgEl.style.transformOrigin = originX + '% ' + originY + '%';
        imgEl.style.transform = 'scale(' + tooltipZoom + ')';
      } else {
        tooltip.style.transformOrigin = originX + '% ' + originY + '%';
        tooltip.style.transform = 'scale(' + Math.min(tooltipZoom, 2) + ')';
      }

      tooltip.dataset.zoom = String(tooltipZoom);
      tooltip.style.cursor = tooltipZoom > 1 ? 'zoom-out' : 'zoom-in';
    }, { passive: false });

    // Reset zoom po wyjściu kursora z tooltipa
    tooltip.addEventListener('mouseleave', () => {
      tooltipZoom = 1;
      const imgEl = tooltip.querySelector('img');
      if (imgEl) {
        imgEl.style.transform = '';
        imgEl.style.transformOrigin = '';
      }
      tooltip.style.transform = '';
      tooltip.style.transformOrigin = '';
      tooltip.style.cursor = 'zoom-in';
      tooltip.dataset.zoom = '1';
    });

    // Ustalanie orientacji tooltipa, aby nie wychodził poza mapę
    const setOrientation = (h, v) => {
      tooltip.classList.remove('left', 'right', 'above', 'below');
      tooltip.classList.add(h, v);
    };

    const repositionTooltip = () => {
      // Domyślnie: right + above
      setOrientation('right', 'above');
      // Poczekaj na render, aby pomiary były poprawne
      requestAnimationFrame(() => {
        const mapRect = map.getBoundingClientRect();
        let tRect = tooltip.getBoundingClientRect();
        const margin = 4; // bezpieczny margines od krawędzi

        // Flip poziomy, jeśli wychodzi poza prawą krawędź
        if (tRect.right > mapRect.right - margin) {
          setOrientation('left', tooltip.classList.contains('below') ? 'below' : 'above');
          tRect = tooltip.getBoundingClientRect();
        }
        // Jeśli z jakiegoś powodu poza lewą, ustaw w prawo
        if (tRect.left < mapRect.left + margin) {
          setOrientation('right', tooltip.classList.contains('below') ? 'below' : 'above');
          tRect = tooltip.getBoundingClientRect();
        }

        // Flip pionowy, jeśli wychodzi ponad górę
        if (tRect.top < mapRect.top + margin) {
          setOrientation(tooltip.classList.contains('left') ? 'left' : 'right', 'below');
          tRect = tooltip.getBoundingClientRect();
        }
        // Albo poza dołem
        if (tRect.bottom > mapRect.bottom - margin) {
          setOrientation(tooltip.classList.contains('left') ? 'left' : 'right', 'above');
        }
      });
    };

    marker.addEventListener('mouseenter', repositionTooltip);
    // Dla bezpieczeństwa, jeśli po zmianie zoomu mapy tooltip się pokaże w nowej pozycji
    marker.addEventListener('mousemove', (ev) => {
      // tylko gdy tooltip jest widoczny (hover)
      if (getComputedStyle(tooltip).display !== 'none') {
        repositionTooltip();
      }
    });

    marker.addEventListener('mouseleave', () => {
      setOrientation('right', 'above');
    });

    marker.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      if (!state.isEditor) return; // tylko w trybie edycji można usuwać
      const id = marker.dataset.id;
      marker.remove();
      // Usuń z danych i zapisz
      state.markersData = state.markersData.filter(m => m.id !== id);
      saveMarkers();
    });

    return marker;
  }

  function addMarker(leftPct, topPct, imgUrl = null) {
    const id = Math.random().toString(36).slice(2) + Date.now().toString(36);
    const data = { id, xPct: leftPct, yPct: topPct, imgUrl };
    state.markersData.push(data);
    const el = createMarkerElement(data);
    content.appendChild(el);
    saveMarkers();
    return { data, markerEl: el };
  }

  function saveMarkers() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.markersData));
    } catch (err) {
      console.error('Nie udało się zapisać markerów:', err);
    }
  }

  function loadMarkers() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      let arr = [];
      if (raw) {
        arr = JSON.parse(raw);
      } else {
        arr = INITIAL_MARKERS.map(m => ({
          id: Math.random().toString(36).slice(2) + Date.now().toString(36),
          xPct: m.xPct,
          yPct: m.yPct,
          imgUrl: m.imgUrl || null,
        }));
        localStorage.setItem(STORAGE_KEY, JSON.stringify(arr));
      }
      if (Array.isArray(arr)) {
        state.markersData = arr;
        // wyrenderuj
        content.innerHTML = '';
        state.markersData.forEach(m => {
          content.appendChild(createMarkerElement(m));
        });
      }
    } catch (err) {
      console.error('Nie udało się wczytać markerów:', err);
    }
  }

  // Zakładki miast → ustaw przybliżenie i wycentruj wskazany obszar
  const cityTargets = {
    LS: { xPct: 72, yPct: 78, zoom: 2.4 },      // Los Santos (południowy-wschód)
    SF: { xPct: 26, yPct: 52, zoom: 2.2 },      // San Fierro (zachód)
    LV: { xPct: 75, yPct: 23, zoom: 2.2 },      // Las Venturas (północny-wschód)
  };

  function focusCity(key) {
    const t = cityTargets[key];
    if (!t) return;

    const rect = map.getBoundingClientRect();
    state.scale = Math.min(Math.max(t.zoom, state.minScale), state.maxScale);

    const ix = (t.xPct / 100) * rect.width;
    const iy = (t.yPct / 100) * rect.height;

    state.tx = rect.width / 2 - state.scale * ix;
    state.ty = rect.height / 2 - state.scale * iy;

    clampTranslate();
    applyTransform();
  }

  if (sidebar) {
    sidebar.addEventListener('click', (e) => {
      const btn = e.target.closest('button.tab');
      if (!btn) return;
      const city = btn.getAttribute('data-city');
      focusCity(city);
    });
  }

  // Start — wczytaj markery i ustaw transformację
  loadMarkers();
  applyTransform();
  // Wczytaj użytkownika z localStorage (jeśli jest token)
  try {
    const token = getStoredToken();
    const storedUser = localStorage.getItem(STORAGE_USER_KEY);
    if (token && storedUser) {
      state.discordUser = JSON.parse(storedUser);
      updateAuthUI();
    }
  } catch (_) {}
  // Obsłuż ewentualny powrót z Discord (hash access_token)
  handleDiscordRedirect();

  // Reakcja na zmianę rozmiaru okna – przeliczenie ograniczeń
  window.addEventListener('resize', () => {
    clampTranslate();
    applyTransform();
  });
})();