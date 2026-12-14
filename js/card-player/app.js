/**
 * Card Player — app bootstrap: store, view, interactions, modals, Drive, Firebase.
 */
(function () {
    'use strict';

    var SIDEBAR_KEY = 'cardmaker_cp_sidebar_collapsed_v1';
    var ONBOARD_KEY = 'cardmaker_cp_onboarding_dismissed_v1';

    var store = CardPlayerStore.create();
    var library = CardPlayerLibrary.create();
    var sfx = CardPlayerSfx.create();
    var root = document.querySelector('.cp-wrap') || document.body;
    var combat = window.CardPlayerCombat
        ? CardPlayerCombat.create({ store: store, library: library, sfx: sfx, onStatus: setStatus })
        : null;
    var view = CardPlayerBoardView.create({ store: store, library: library, root: root, combat: combat });
    var sync = CardPlayerFirebaseSync.create({
        store: store,
        onStatus: setStatus
    });
    var turns = CardPlayerTurns.create({
        store: store,
        library: library,
        sfx: sfx,
        combat: combat,
        onStatus: setStatus
    });
    var bot = null;

    function requireMyTurn() {
        if (store.isMyTurn()) return true;
        setStatus('Wait for your turn to move cards');
        return false;
    }

    var Z = store.ZONES;
    var deckBuilderQty = Object.create(null);

    function $(id) { return document.getElementById(id); }

    function setStatus(msg) {
        var el = $('cpStatus');
        if (el) el.textContent = msg || '';
    }

    function setFirebaseStatus(msg) {
        var el = $('cpFirebaseStatus');
        if (el) el.textContent = msg || '';
    }

    function openModal(id) {
        var m = $(id);
        if (!m) return;
        m.classList.add('is-open');
        m.setAttribute('aria-hidden', 'false');
    }

    function closeModal(id) {
        var m = $(id);
        if (!m) return;
        m.classList.remove('is-open');
        m.setAttribute('aria-hidden', 'true');
    }

    function activeBoard() {
        return store.activeBoardId();
    }

    function refreshStats() {
        var all = library.allCards();
        var deckN = store.getDeckIds(activeBoard()).length;
        var libEl = $('cpStatLibrary');
        var deckEl = $('cpStatDeck');
        if (libEl) libEl.textContent = 'Library: ' + all.length;
        if (deckEl) deckEl.textContent = 'Deck: ' + deckN;
        var ready = $('cpReadyBanner');
        if (ready) ready.hidden = deckN === 0;
        var drawBtn = $('cpDraw');
        if (drawBtn) drawBtn.disabled = deckN === 0;
        var draw7 = $('cpDrawHand');
        if (draw7) draw7.disabled = deckN === 0;
        var onboardDraw7 = $('cpOnboardDraw7');
        if (onboardDraw7) onboardDraw7.disabled = deckN === 0;
        var nameEl = $('cpCommanderName');
        var cid = store.getSeatCommanderId ? store.getSeatCommanderId(activeBoard()) : store.getState().commanderId;
        if (nameEl) {
            nameEl.textContent = cid ? library.displayName(cid) : '—';
        }
        var clearCmd = $('cpClearCommander');
        if (clearCmd) clearCmd.disabled = !cid;
    }

    function persistActiveDeck() {
        library.saveDeckIds(store.getDeckIds(activeBoard()));
    }

    function applyDeckToActive(ids) {
        store.setDeck(activeBoard(), ids);
        persistActiveDeck();
        library.prefetchIds(ids, 16);
        refreshStats();
        setStatus('Deck loaded (' + ids.length + ' cards)');
    }

    function isCommanderCard(c) {
        if (!c) return false;
        var t = String(c.type || (c.state && c.state.fields && (c.state.fields.Type || c.state.fields.CardType)) || '');
        return /commander/i.test(t);
    }

    function pickRandomCommander(excludeId) {
        var pool = library.ownedLibrary().filter(isCommanderCard);
        if (!pool.length) pool = library.allCards().filter(isCommanderCard);
        if (!pool.length) return '';
        var filtered = excludeId && pool.length > 1
            ? pool.filter(function (c) { return c.id !== excludeId; })
            : pool;
        var list = filtered.length ? filtered : pool;
        return list[Math.floor(Math.random() * list.length)].id;
    }

    function ensureSeatCommander(boardId, excludeId) {
        if (!store.getSeatCommanderId || !store.setSeatCommander) return '';
        var cur = store.getSeatCommanderId(boardId);
        if (cur && library.getById(cur)) return cur;
        var picked = pickRandomCommander(excludeId || '');
        if (picked) {
            store.setSeatCommander(boardId, picked);
            if (boardId === activeBoard()) library.setCommanderId(picked);
        }
        return picked;
    }

    function hydrateDeckFromStorage() {
        var ids = library.loadPersistedDeckIds().filter(function (id) {
            return !!library.getById(id);
        });
        store.setDeck('p1', ids);
        store.setDeck('p2', ids.slice());
        var cmd = library.getCommanderId();
        if (cmd && library.getById(cmd)) {
            store.setSeatCommander('p1', cmd);
        } else {
            ensureSeatCommander('p1', '');
        }
        refreshStats();
    }

    /* —— Modals: Draw N —— */
    function wireDrawN() {
        var openBtn = $('cpDrawN');
        var closeBtn = $('cpDrawNModalClose');
        var backdrop = $('cpDrawNModalBackdrop');
        var confirm = $('cpDrawNConfirm');
        if (openBtn) openBtn.addEventListener('click', function () { openModal('cpDrawNModal'); });
        if (closeBtn) closeBtn.addEventListener('click', function () { closeModal('cpDrawNModal'); });
        if (backdrop) backdrop.addEventListener('click', function () { closeModal('cpDrawNModal'); });
        if (confirm) confirm.addEventListener('click', function () {
            var n = parseInt((($('cpDrawNInput') && $('cpDrawNInput').value) || '1'), 10);
            if (isNaN(n) || n < 1) n = 1;
            var drawn = store.drawToHand(activeBoard(), n);
            sfx.draw();
            setStatus('Drew ' + drawn.length);
            closeModal('cpDrawNModal');
            refreshStats();
        });
    }

    /* —— Deck / discard / treasure search —— */
    function renderSearchList(containerId, cards, onPick) {
        var box = $(containerId);
        if (!box) return;
        box.innerHTML = '';
        if (!cards.length) {
            box.innerHTML = '<p class="cp-muted" style="padding:12px;">No cards</p>';
            return;
        }
        cards.forEach(function (c) {
            var row = document.createElement('div');
            row.className = 'cp-modal-row';
            row.innerHTML = '<span></span><button type="button" class="cp-btn">Take</button>';
            row.querySelector('span').textContent = library.displayName(c.libId);
            row.querySelector('button').addEventListener('click', function () { onPick(c); });
            box.appendChild(row);
        });
    }

    function openDeckSearch(boardId) {
        var ids = store.getDeckIds(boardId);
        var fake = ids.map(function (libId, i) {
            return { id: 'deck-' + i, libId: libId, _i: i };
        });
        openModal('cpDeckSearchModal');
        renderSearchList('cpDeckSearchList', fake, function (c) {
            var d = store.getDeckIds(boardId);
            var idx = c._i;
            if (idx < 0 || idx >= d.length) return;
            var libId = d.splice(idx, 1)[0];
            store.setDeck(boardId, d);
            store.addCard(boardId, { libId: libId, zone: Z.HAND, fromDeck: true, order: store.nextOrder(boardId, Z.HAND) });
            sfx.draw();
            closeModal('cpDeckSearchModal');
            refreshStats();
        });
    }

    function openDiscardSearch(boardId) {
        openModal('cpDiscardSearchModal');
        renderSearchList('cpDiscardSearchList', store.cardsInZone(boardId, Z.DISCARD), function (c) {
            store.moveCard(c.id, { zone: Z.HAND });
            sfx.draw();
            closeModal('cpDiscardSearchModal');
        });
    }

    function openTreasureModal(boardId) {
        openModal('cpTreasureModal');
        renderSearchList('cpTreasureList', store.cardsInZone(boardId, Z.TREASURE), function (c) {
            store.moveCard(c.id, { rot: ((c.rot || 0) + 90) % 360 });
            sfx.place();
            openTreasureModal(boardId);
        });
    }

    function wireSimpleModals() {
        ['cpDeckSearchModal', 'cpDiscardSearchModal', 'cpTreasureModal', 'cpCommanderModal', 'cpDeckModal'].forEach(function (id) {
            var close = $(id + 'Close');
            var backdrop = $(id + 'Backdrop');
            if (close) close.addEventListener('click', function () { closeModal(id); });
            if (backdrop) backdrop.addEventListener('click', function () { closeModal(id); });
        });
    }

    /* —— Commander —— */
    function openCommanderModal() {
        var box = $('cpCommanderList');
        if (!box) return;
        box.innerHTML = '';
        library.allCards().forEach(function (c) {
            var row = document.createElement('div');
            row.className = 'cp-modal-row';
            row.innerHTML = '<span></span><button type="button" class="cp-btn cp-btn-primary">Select</button>';
            row.querySelector('span').textContent = c.name || library.displayName(c.id);
            row.querySelector('button').addEventListener('click', function () {
                store.setCommander(c.id);
                library.setCommanderId(c.id);
                closeModal('cpCommanderModal');
                refreshStats();
                setStatus('Commander set');
            });
            box.appendChild(row);
        });
        openModal('cpCommanderModal');
    }

    /* —— Quick deck builder —— */
    function renderDeckBuilder() {
        var box = $('cpDeckLibList');
        var q = (($('cpDeckLibSearch') && $('cpDeckLibSearch').value) || '').toLowerCase();
        var hideZero = $('cpDeckHideZero') && $('cpDeckHideZero').checked;
        box.innerHTML = '';
        var guest = library.isGuestPlay && library.isGuestPlay();
        library.allCards().forEach(function (c) {
            if (!library.owns(c.id) && !library.isAdmin() && !guest) return;
            var qty = deckBuilderQty[c.id] | 0;
            var maxQ = library.ownedQty(c.id);
            if (hideZero && qty === 0) return;
            if (q && (c.name || '').toLowerCase().indexOf(q) === -1 && c.id.toLowerCase().indexOf(q) === -1) return;
            var row = document.createElement('div');
            row.className = 'cp-modal-row';
            row.innerHTML =
                '<span></span>' +
                '<label class="cp-qty">Qty <input type="number" min="0" max="' + maxQ + '" value="' + qty + '" /></label>';
            row.querySelector('span').textContent = c.name || c.id;
            row.querySelector('input').addEventListener('change', function (ev) {
                var v = Math.max(0, parseInt(ev.target.value, 10) || 0);
                if (!library.isAdmin()) v = Math.min(v, maxQ);
                deckBuilderQty[c.id] = v;
                ev.target.value = String(v);
                updateDeckBuilderSummary();
            });
            box.appendChild(row);
        });
        updateDeckBuilderSummary();
    }

    function updateDeckBuilderSummary() {
        var total = 0;
        Object.keys(deckBuilderQty).forEach(function (id) { total += deckBuilderQty[id] | 0; });
        var el = $('cpDeckSummary');
        if (el) el.textContent = total + ' cards in list';
    }

    function buildIdsFromQty() {
        var ids = [];
        Object.keys(deckBuilderQty).forEach(function (id) {
            var n = deckBuilderQty[id] | 0;
            var i;
            for (i = 0; i < n; i++) ids.push(id);
        });
        return ids;
    }

    function openDeckModal() {
        deckBuilderQty = Object.create(null);
        store.getDeckIds(activeBoard()).forEach(function (id) {
            deckBuilderQty[id] = (deckBuilderQty[id] | 0) + 1;
        });
        var nameInput = $('cpDeckNameInput');
        if (nameInput) nameInput.value = library.getDeckName();
        renderDeckBuilder();
        refreshDriveDeckList();
        openModal('cpDeckModal');
    }

    function deckFileName(name) {
        var base = String(name || 'play-deck').trim().replace(/[^\w\-]+/g, '-').replace(/-+/g, '-') || 'play-deck';
        var ext = (window.CPDrive && CPDrive.DECK_FILE_EXTENSION) || '.cardmaker-deck.json';
        if (base.toLowerCase().endsWith(ext.toLowerCase())) return base;
        return base + ext;
    }

    function refreshDriveDeckList() {
        var box = $('cpDriveDeckList');
        if (!box) return;
        box.innerHTML = '<p class="cp-muted" style="padding:10px;">Checking Drive…</p>';
        if (!window.CPDrive || !CPDrive.hasDriveConfig || !CPDrive.hasDriveConfig()) {
            box.innerHTML = '<p class="cp-muted" style="padding:10px;">Drive not configured.</p>';
            return;
        }
        if (!CPDrive.isSignedIn || !CPDrive.isSignedIn()) {
            box.innerHTML = '<p class="cp-muted" style="padding:10px;">Sign in to Drive from Card Maker to load decks.</p>';
            return;
        }
        CPDrive.ensureDriveTokenBeforeDriveOp().then(function (ok) {
            if (!ok) {
                box.innerHTML = '<p class="cp-muted" style="padding:10px;">Drive auth required.</p>';
                return null;
            }
            return CPDrive.listDeckFiles();
        }).then(function (files) {
            if (!files) return;
            box.innerHTML = '';
            if (!files.length) {
                box.innerHTML = '<p class="cp-muted" style="padding:10px;">No saved decks.</p>';
                return;
            }
            files.forEach(function (f) {
                var row = document.createElement('div');
                row.className = 'cp-modal-row';
                row.innerHTML = '<span></span><button type="button" class="cp-btn cp-btn-primary">Load</button>';
                row.querySelector('span').textContent = f.name || f.id;
                row.querySelector('button').addEventListener('click', function () {
                    CPDrive.fetchDriveFileMedia(f.id).then(function (text) {
                        var data = JSON.parse(text);
                        var ids = (data && data.cardIds) || (data && data.deckIds) || [];
                        ids = ids.filter(function (id) { return !!library.getById(id); });
                        applyDeckToActive(ids);
                        if (data && data.name) library.setDeckName(data.name);
                        if (data && data.commanderId && library.getById(data.commanderId)) {
                            store.setCommander(data.commanderId);
                            library.setCommanderId(data.commanderId);
                        }
                        closeModal('cpDeckModal');
                        refreshStats();
                    }).catch(function (err) {
                        setStatus('Load failed: ' + (err && err.message ? err.message : err));
                    });
                });
                box.appendChild(row);
            });
        }).catch(function (err) {
            box.innerHTML = '<p class="cp-muted" style="padding:10px;">Drive error.</p>';
            setStatus(String(err && err.message ? err.message : err));
        });
    }

    function saveDriveDeck() {
        if (!window.CPDrive || !CPDrive.saveDeckToDrive) {
            setStatus('Drive deck save unavailable');
            return;
        }
        var name = (($('cpDeckNameInput') && $('cpDeckNameInput').value) || 'Play deck').trim();
        library.setDeckName(name);
        var payload = {
            name: name,
            cardIds: buildIdsFromQty(),
            commanderId: store.getState().commanderId || ''
        };
        CPDrive.ensureDriveTokenBeforeDriveOp().then(function (ok) {
            if (!ok) throw new Error('Drive auth required');
            return CPDrive.saveDeckToDrive(deckFileName(name), JSON.stringify(payload));
        }).then(function () {
            setStatus('Deck saved to Drive');
            refreshDriveDeckList();
        }).catch(function (err) {
            setStatus('Save failed: ' + (err && err.message ? err.message : err));
        });
    }

    /* —— Sidebar —— */
    function isCompactPlay() {
        try {
            return window.matchMedia('(max-width: 900px)').matches;
        } catch (e) {
            return false;
        }
    }

    function wireSidebar() {
        var main = $('cpMain');
        var btn = $('cpSidebarToggle');
        if (!main || !btn) return;
        try {
            if (isCompactPlay()) {
                /* Phones: start with board full-screen; controls open as a drawer. */
                main.classList.add('cp-sidebar-collapsed');
            } else if (localStorage.getItem(SIDEBAR_KEY) === '1') {
                main.classList.add('cp-sidebar-collapsed');
            }
        } catch (e) { /* ignore */ }
        function sync() {
            var collapsed = main.classList.contains('cp-sidebar-collapsed');
            var compact = isCompactPlay();
            btn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
            if (compact) {
                btn.textContent = collapsed ? 'Controls ▴' : 'Close controls ▾';
                btn.title = collapsed ? 'Show play controls' : 'Hide play controls';
            } else {
                btn.textContent = collapsed ? '›' : '‹';
                btn.title = collapsed ? 'Show sidebar' : 'Hide sidebar';
            }
            if (!compact) {
                try { localStorage.setItem(SIDEBAR_KEY, collapsed ? '1' : '0'); } catch (e2) { /* ignore */ }
            }
        }
        sync();
        btn.addEventListener('click', function () {
            main.classList.toggle('cp-sidebar-collapsed');
            sync();
        });
        var play = document.querySelector('.cp-panel-play');
        if (play) {
            play.addEventListener('pointerdown', function () {
                if (!isCompactPlay()) return;
                if (main.classList.contains('cp-sidebar-collapsed')) return;
                main.classList.add('cp-sidebar-collapsed');
                sync();
            });
        }
        try {
            window.matchMedia('(max-width: 900px)').addEventListener('change', function () {
                if (isCompactPlay()) main.classList.add('cp-sidebar-collapsed');
                sync();
            });
        } catch (e3) { /* ignore */ }
    }

    /* —— Onboarding —— */
    function wireOnboarding() {
        var panel = $('cpOnboarding');
        if (!panel) return;
        try {
            if (localStorage.getItem(ONBOARD_KEY) === '1') {
                panel.hidden = true;
                return;
            }
        } catch (e) { /* ignore */ }
        panel.hidden = false;
        function dismiss() {
            panel.hidden = true;
            try { localStorage.setItem(ONBOARD_KEY, '1'); } catch (e2) { /* ignore */ }
        }
        $('cpOnboardDismiss').addEventListener('click', dismiss);
        $('cpOnboardImport').addEventListener('click', function () { $('cpImportFile').click(); });
        $('cpOnboardQuickDeck').addEventListener('click', openDeckModal);
        $('cpOnboardUseAll').addEventListener('click', useOwnedAsDeck);
        if ($('cpOnboardRandom60')) {
            $('cpOnboardRandom60').addEventListener('click', useRandom60Deck);
        }
        if ($('cpOnboardBot')) {
            $('cpOnboardBot').addEventListener('click', function () {
                if (startBotMatch()) dismiss();
            });
        }
        if ($('cpOnboardJoin')) {
            $('cpOnboardJoin').addEventListener('click', function () {
                var raw = ($('cpOnboardRoomId') && $('cpOnboardRoomId').value) || '';
                connectRoom(raw).then(function () { dismiss(); }).catch(function () {});
            });
        }
        $('cpOnboardDraw7').addEventListener('click', function () {
            store.drawToHand(activeBoard(), 7);
            sfx.draw();
            dismiss();
            refreshStats();
        });
    }

    function useOwnedAsDeck() {
        var ids = library.ownedLibrary().map(function (c) { return c.id; });
        if (!ids.length) ids = library.allCards().map(function (c) { return c.id; });
        applyDeckToActive(ids);
    }

    function shuffleCopy(list) {
        var out = list.slice();
        var i;
        for (i = out.length - 1; i > 0; i--) {
            var j = Math.floor(Math.random() * (i + 1));
            var tmp = out[i];
            out[i] = out[j];
            out[j] = tmp;
        }
        return out;
    }

    /**
     * Build a randomized 60-card deck using 3–4 copies of each selected card
     * (excluding Commanders, which start in the Commander zone).
     */
    function buildRandom60Ids() {
        var TARGET = 60;
        var pool = library.ownedLibrary().filter(function (c) { return !isCommanderCard(c); });
        if (!pool.length) pool = library.allCards().filter(function (c) { return !isCommanderCard(c); });
        if (!pool.length) pool = library.allCards();
        if (!pool.length) return [];

        var shuffled = shuffleCopy(pool);
        var ids = [];
        var uniqueCount = 0;
        var idx = 0;

        while (ids.length < TARGET && idx < shuffled.length) {
            var remaining = TARGET - ids.length;
            var copies;
            if (remaining === 9) copies = 3;
            else if (remaining === 8) copies = 4;
            else if (remaining === 6) copies = 3;
            else if (remaining <= 4) copies = remaining;
            else copies = Math.random() < 0.5 ? 3 : 4;

            var card = shuffled[idx++];
            var k;
            for (k = 0; k < copies; k++) ids.push(card.id);
            uniqueCount++;
        }

        /* Fallback if library has fewer than 15 unique cards: top up to 60. */
        var wrapIdx = 0;
        while (ids.length < TARGET && shuffled.length) {
            ids.push(shuffled[wrapIdx % shuffled.length].id);
            wrapIdx++;
        }

        return { ids: shuffleCopy(ids), uniqueCount: uniqueCount };
    }

    function useRandom60Deck() {
        var built = buildRandom60Ids();
        if (!built || !built.ids || !built.ids.length) {
            setStatus('No cards in library yet');
            return;
        }
        applyDeckToActive(built.ids);
        var board = activeBoard();
        var oppBoard = board === 'p2' ? 'p1' : 'p2';
        var exclude = store.getSeatCommanderId ? store.getSeatCommanderId(oppBoard) : '';
        var cmd = pickRandomCommander(exclude);
        if (cmd && store.setSeatCommander) {
            store.setSeatCommander(board, cmd);
            if (board === 'p1' || !store.getState().localSeat) library.setCommanderId(cmd);
        }
        refreshStats();
        sfx.place();
        var cmdName = cmd ? library.displayName(cmd) : 'none';
        setStatus('Random 60-card deck + Commander: ' + cmdName +
            ' (' + built.uniqueCount + ' unique cards)');
    }

    function extractRoomId(raw) {
        var s = String(raw || '').trim();
        if (!s) return 'whimsy-' + Math.floor(1000 + Math.random() * 9000);
        if (/^https?:\/\//i.test(s) || s.indexOf('room=') !== -1) {
            try {
                var u = new URL(/^https?:\/\//i.test(s) ? s : ('https://example.invalid/?' + s.replace(/^\?/, '')));
                var param = u.searchParams.get('room');
                if (param) return sync.normalizeRoomId(param);
            } catch (e) { /* fall through */ }
        }
        return sync.normalizeRoomId(s);
    }

    function syncBotButton(active) {
        var btn = $('cpBotToggle');
        if (btn) btn.textContent = active ? 'Stop Bot' : 'Play vs Bot';
    }

    function ensureBot() {
        if (bot) return bot;
        if (!window.CardPlayerBot || !combat) {
            setStatus('Bot/combat failed to load — refresh the page');
            return null;
        }
        bot = window.CardPlayerBot.create({
            store: store,
            library: library,
            sfx: sfx,
            combat: combat,
            buildRandom60: buildRandom60Ids,
            pickRandomCommander: pickRandomCommander,
            onStatus: setStatus,
            onModeChange: syncBotButton
        });
        return bot;
    }

    function startBotMatch() {
        var b = ensureBot();
        if (!b) return false;
        if (sync.isConnected()) sync.disconnect();
        var ok = b.start();
        if (ok) {
            refreshStats();
            /* Collapse controls drawer on mobile so the 2-player board + coin flip are immediately visible. */
            if (isCompactPlay()) {
                var main = $('cpMain');
                if (main) main.classList.add('cp-sidebar-collapsed');
                var toggle = $('cpSidebarToggle');
                if (toggle) {
                    toggle.setAttribute('aria-expanded', 'false');
                    toggle.textContent = 'Controls ▴';
                }
            }
        }
        return ok;
    }

    function connectRoom(raw) {
        if (bot && bot.isActive()) bot.stop();
        var rid = extractRoomId(raw);
        setFirebaseStatus('Connecting…');
        return sync.connect(rid).then(function (info) {
            var disc = $('cpFirebaseDisconnect');
            var copy = $('cpCopyRoomLink');
            var room = $('cpRoomId');
            if (disc) disc.disabled = false;
            if (copy) copy.disabled = false;
            if (room) room.value = info.roomId;
            /* Auto-assign a Commander for this player's seat if none is placed yet. */
            var myBoard = info.seat === 2 ? 'p2' : 'p1';
            var oppBoard = info.seat === 2 ? 'p1' : 'p2';
            var oppCmd = store.getSeatCommanderId ? store.getSeatCommanderId(oppBoard) : '';
            ensureSeatCommander(myBoard, oppCmd);
            refreshStats();
            setFirebaseStatus('Player ' + info.seat + ' in “' + info.roomId + '”');
            return info;
        }).catch(function (err) {
            setFirebaseStatus(err && err.message ? err.message : 'Connect failed');
            throw err;
        });
    }

    /* —— Main controls —— */
    function on(id, evt, fn) {
        var el = $(id);
        if (el) el.addEventListener(evt, fn);
    }

    function wireControls() {
        on('cpRefresh', 'click', function () {
            library.refresh().then(function () {
                refreshStats();
                setStatus('Library refreshed');
            });
        });
        on('cpImportBtn', 'click', function () { var f = $('cpImportFile'); if (f) f.click(); });
        on('cpImportFile', 'change', function (ev) {
            library.importJsonFiles(ev.target.files).then(function () {
                refreshStats();
                setStatus('Imported cards');
                ev.target.value = '';
            }).catch(function (err) {
                setStatus('Import failed: ' + (err && err.message ? err.message : err));
            });
        });
        on('cpOpenDeckModal', 'click', openDeckModal);
        on('cpBotToggle', 'click', function () {
            var b = ensureBot();
            if (!b) return;
            if (b.isActive()) b.stop();
            else startBotMatch();
        });
        on('cpRandom60', 'click', useRandom60Deck);
        on('cpUseAll', 'click', useOwnedAsDeck);
        on('cpShuffle', 'click', function () {
            if (!requireMyTurn()) return;
            store.shuffleDeck(activeBoard());
            persistActiveDeck();
            library.prefetchIds(store.getDeckIds(activeBoard()), 16);
            sfx.place();
            setStatus('Shuffled');
        });
        on('cpDraw', 'click', function () {
            if (!requireMyTurn()) return;
            var card = store.drawToField(
                activeBoard(),
                0.12 + Math.random() * 0.55,
                0.1 + Math.random() * 0.45
            );
            if (card) sfx.place();
            else setStatus('Deck empty');
            refreshStats();
        });
        on('cpClearField', 'click', function () {
            if (!requireMyTurn()) return;
            store.clearBoard(activeBoard(), { keepCommander: true });
            setStatus('Field cleared');
        });
        on('cpDrawHand', 'click', function () {
            if (!requireMyTurn()) return;
            var drawn = store.drawToHand(activeBoard(), 7);
            sfx.draw();
            setStatus('Drew ' + drawn.length);
            refreshStats();
            var ob = $('cpOnboarding');
            if (ob) ob.hidden = true;
        });
        on('cpUntapAll', 'click', function () {
            if (!requireMyTurn()) return;
            store.untapAll(activeBoard());
            sfx.place();
        });
        on('cpShuffleDiscard', 'click', function () {
            if (!requireMyTurn()) return;
            store.shuffleDiscardIntoDeck(activeBoard());
            persistActiveDeck();
            sfx.place();
            refreshStats();
            setStatus('Discard shuffled into deck');
        });
        on('cpMulligan', 'click', function () {
            if (!requireMyTurn()) return;
            store.mulligan(activeBoard());
            persistActiveDeck();
            sfx.draw();
            refreshStats();
            setStatus('Mulligan');
        });
        on('cpSelectCommander', 'click', openCommanderModal);
        on('cpClearCommander', 'click', function () {
            store.setCommander('');
            library.setCommanderId('');
            refreshStats();
        });
        on('cpSfxToggle', 'click', function () {
            var muted = sfx.toggle();
            var t = $('cpSfxToggle');
            if (t) {
                t.textContent = muted ? 'Sound: off' : 'Sound: on';
                t.setAttribute('aria-pressed', muted ? 'false' : 'true');
            }
        });
        var sfxBtn = $('cpSfxToggle');
        if (sfxBtn) sfxBtn.textContent = sfx.isMuted() ? 'Sound: off' : 'Sound: on';

        on('cpDeckApply', 'click', function () {
            applyDeckToActive(buildIdsFromQty());
            closeModal('cpDeckModal');
        });
        on('cpDeckSaveDrive', 'click', saveDriveDeck);
        on('cpDeckLibSearch', 'input', renderDeckBuilder);
        on('cpDeckHideZero', 'change', renderDeckBuilder);

        on('cpFirebaseConnect', 'click', function () {
            var rid = (($('cpRoomId') && $('cpRoomId').value) || '').trim();
            connectRoom(rid).catch(function () {});
        });
        on('cpFirebaseDisconnect', 'click', function () {
            var disc = $('cpFirebaseDisconnect');
            var copy = $('cpCopyRoomLink');
            if (disc) disc.disabled = true;
            setFirebaseStatus('Leaving room…');
            Promise.resolve(sync.disconnect()).then(function () {
                if (copy) copy.disabled = true;
                setFirebaseStatus('Disconnected');
            }).catch(function () {
                if (copy) copy.disabled = true;
                setFirebaseStatus('Disconnected');
            });
        });
        on('cpCopyRoomLink', 'click', function () {
            var rid = sync.getRoomId() || (($('cpRoomId') && $('cpRoomId').value) || '');
            var url = sync.buildShareUrl(sync.normalizeRoomId(rid));
            if (navigator.clipboard && navigator.clipboard.writeText) {
                navigator.clipboard.writeText(url).then(function () {
                    setFirebaseStatus('Link copied');
                });
            } else {
                setFirebaseStatus(url);
            }
        });

        on('cpEndTurnSidebar', 'click', function () {
            var turn = store.endTurn();
            if (!turn) {
                setStatus('Not your turn');
                return;
            }
            setStatus('Turn passed to Player ' + turn.activeSeat);
        });
        on('cpSpendWealthSidebar', 'click', function () {
            if (!combat || !combat.spendWealthToDraw) {
                setStatus('Combat rules not loaded');
                return;
            }
            if (!store.isMyTurn()) {
                setStatus('Wait for your turn');
                return;
            }
            var result = combat.spendWealthToDraw(store.activeBoardId(), 1);
            if (!result.ok) setStatus('Need 4 ready Wealth to draw');
        });
    }

    function syncEndTurnSidebar() {
        var st = store.getState();
        var turn = st.turn || {};
        var show = !!st.localSeat && turn.phase === 'play';
        var myTurn = show && store.isMyTurn();
        var endBtn = $('cpEndTurnSidebar');
        if (endBtn) {
            endBtn.hidden = !show;
            endBtn.disabled = !myTurn;
        }
        var spendBtn = $('cpSpendWealthSidebar');
        if (spendBtn) {
            spendBtn.hidden = !show;
            spendBtn.disabled = !myTurn;
        }
    }

    function initRoomFromUrl() {
        try {
            var u = new URL(window.location.href);
            var room = u.searchParams.get('room');
            if (room) {
                $('cpRoomId').value = room;
                setFirebaseStatus('Room from link — press Connect');
            }
        } catch (e) { /* ignore */ }
    }

    var interactions = CardPlayerInteractions.create({
        store: store,
        view: view,
        library: library,
        sfx: sfx,
        combat: combat,
        root: root,
        onStatus: setStatus,
        openDeckSearch: openDeckSearch,
        openDiscardSearch: openDiscardSearch,
        openTreasureModal: openTreasureModal
    });

    if (combat && combat.subscribe) {
        combat.subscribe(function () {
            if (view && view.render) view.render();
        });
    }

    store.subscribe(function () {
        refreshStats();
        syncEndTurnSidebar();
    });

    /* Localhost helper so layout tests can force a room seat without Firebase. */
    try {
        if (/^(localhost|127\.0\.0\.1)$/i.test(location.hostname)) {
            window.__CardPlayerDebug = {
                setSeat: function (seat) { store.setLocalSeat(seat || null); },
                startCoin: function (side) { store.startCoinFlip(side || (Math.random() < 0.5 ? 'heads' : 'tails')); },
                store: store,
                library: library,
                combat: combat
            };
        }
    } catch (eDbg) { /* ignore */ }

    function boot() {
        wireSidebar();
        wireDrawN();
        wireSimpleModals();
        wireControls();
        wireOnboarding();
        interactions.bind();
        turns.bind();
        initRoomFromUrl();
        syncEndTurnSidebar();
        view.render();
        library.refresh().then(function () {
            hydrateDeckFromStorage();
            library.prefetchIds(store.getDeckIds(activeBoard()), 16);
            view.render();
            refreshStats();
            var draw7 = $('cpOnboardDraw7');
            if (draw7) draw7.disabled = store.getDeckIds(activeBoard()).length === 0;
            var n = library.allCards().length;
            if (library.isGuestPlay && library.isGuestPlay()) {
                setStatus(n ? ('Guest ready — ' + n + ' catalog cards') : 'Guest ready — no catalog cards found');
            } else {
                setStatus('Ready');
            }
        });
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', boot);
    } else {
        boot();
    }
})();
