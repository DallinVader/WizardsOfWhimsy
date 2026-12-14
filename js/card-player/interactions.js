/**
 * Card Player — hybrid pointer controls: drag, select, action menu, preview overlay.
 */
(function (global) {
    'use strict';

    function createInteractions(opts) {
        var store = opts.store;
        var view = opts.view;
        var sfx = opts.sfx;
        var combat = opts.combat || null;
        var root = opts.root;
        var onStatus = opts.onStatus || function () {};
        var openDeckSearch = opts.openDeckSearch || function () {};
        var openDiscardSearch = opts.openDiscardSearch || function () {};
        var openTreasureModal = opts.openTreasureModal || function () {};
        var Z = store.ZONES;

        var drag = null;
        var longPressTimer = null;
        var longPressFired = false;
        var previewEl = null;
        var actionEl = null;
        var finePointer = true;
        var hoverCardId = null;
        var hoverLeaveTimer = null;
        var previewReq = 0;
        var previewCardId = null;
        /* Mobile: single tap → inspect, double tap → action menu. */
        var lastTapCardId = null;
        var lastTapAt = 0;
        var lastTapX = 0;
        var lastTapY = 0;
        var pendingTapTimer = null;
        /* Generous window — phones often space double-taps ~300–450ms apart. */
        var DOUBLE_TAP_MS = 450;
        /* Assault targeting: pick attacker, then tap an enemy Unit/Holding/Commander. */
        var assaultMode = null; /* { attackerId } */
        var assaultBannerEl = null;
        /* Bank Treasure: pick card to bank, then discard a different hand card first. */
        var treasureMode = null; /* { bankId, boardId } */
        var treasureBannerEl = null;

        function refreshPointerMode(ev) {
            try {
                finePointer = window.matchMedia('(hover: hover) and (pointer: fine)').matches;
            } catch (e1) {
                finePointer = true;
            }
            /* Real phones / first touch: always use tap + double-tap UX. */
            if (ev && (ev.pointerType === 'touch' || ev.pointerType === 'pen')) {
                finePointer = false;
            } else {
                try {
                    if (window.matchMedia('(hover: none), (pointer: coarse)').matches) {
                        finePointer = false;
                    }
                } catch (e2) { /* ignore */ }
            }
        }
        refreshPointerMode(null);

        function clearPendingTap() {
            if (pendingTapTimer) {
                clearTimeout(pendingTapTimer);
                pendingTapTimer = null;
            }
        }

        function ensurePreview() {
            if (previewEl) return previewEl;
            previewEl = document.createElement('div');
            previewEl.className = 'cp-preview-pop';
            previewEl.hidden = true;
            previewEl.innerHTML =
                '<button type="button" class="cp-preview-backdrop" aria-label="Close preview"></button>' +
                '<div class="cp-preview-sheet" role="dialog" aria-label="Card preview">' +
                    '<div class="cp-preview-nav">' +
                        '<button type="button" class="cp-preview-nav-btn" data-preview-act="prev" aria-label="Previous card">‹</button>' +
                        '<button type="button" class="cp-preview-nav-btn" data-preview-act="next" aria-label="Next card">›</button>' +
                    '</div>' +
                    '<img alt="" />' +
                    '<p class="cp-preview-meta" id="cpPreviewMeta"></p>' +
                    '<div class="cp-preview-actions">' +
                        '<button type="button" class="cp-btn cp-btn-primary" data-preview-act="assault" hidden>Assault</button>' +
                        '<button type="button" class="cp-btn cp-btn-primary" data-preview-act="field" hidden>Play to field</button>' +
                        '<button type="button" class="cp-btn cp-btn-primary" data-preview-act="tap" hidden>Tap</button>' +
                        '<button type="button" class="cp-btn cp-btn-primary" data-preview-act="untap" hidden>Untap</button>' +
                        '<button type="button" class="cp-btn" data-preview-act="treasure" hidden>Treasure</button>' +
                        '<button type="button" class="cp-btn" data-preview-act="flip" hidden>Flip</button>' +
                        '<button type="button" class="cp-btn" data-preview-act="hand" hidden>To hand</button>' +
                        '<button type="button" class="cp-btn" data-preview-act="discard" hidden>Discard</button>' +
                        '<button type="button" class="cp-btn" data-preview-act="actions" hidden>More…</button>' +
                        '<button type="button" class="cp-btn" data-preview-act="close">Close</button>' +
                    '</div>' +
                '</div>';
            document.body.appendChild(previewEl);
            previewEl.addEventListener('click', function (ev) {
                var actBtn = ev.target.closest('[data-preview-act]');
                if (actBtn) {
                    var act = actBtn.getAttribute('data-preview-act');
                    var id = previewCardId;
                    var found = id ? store.findCard(id) : null;
                    if (act === 'close') {
                        clearTapMemory();
                        hidePreview();
                        return;
                    }
                    if (act === 'prev' || act === 'next') {
                        stepHandPreview(act === 'next' ? 1 : -1);
                        return;
                    }
                    if (act === 'actions') {
                        clearTapMemory();
                        hidePreview();
                        if (found && store.canEdit(found.boardId)) {
                            openCardActions(found, window.innerWidth / 2, window.innerHeight * 0.42);
                        }
                        return;
                    }
                    if (act === 'assault') {
                        clearTapMemory();
                        hidePreview();
                        if (found) beginAssault(found.card.id);
                        return;
                    }
                    if (found && store.canEdit(found.boardId)) {
                        clearTapMemory();
                        hidePreview();
                        runAction(found.card.id, act);
                        return;
                    }
                }
                /*
                 * Double-tap's second hit often lands on the dimmer or big card
                 * (preview already covered the table card). Prefer actions over dismiss.
                 */
                if (tryConsumeDoubleTapFromPreview(ev.clientX, ev.clientY)) return;
                if (ev.target.classList.contains('cp-preview-backdrop')) {
                    clearTapMemory();
                    hidePreview();
                }
            });
            var touchX = null;
            previewEl.addEventListener('touchstart', function (ev) {
                if (!ev.touches || !ev.touches[0]) return;
                touchX = ev.touches[0].clientX;
            }, { passive: true });
            previewEl.addEventListener('touchend', function (ev) {
                if (touchX == null || !ev.changedTouches || !ev.changedTouches[0]) return;
                var dx = ev.changedTouches[0].clientX - touchX;
                touchX = null;
                if (Math.abs(dx) < 48) return;
                stepHandPreview(dx < 0 ? 1 : -1);
            }, { passive: true });
            return previewEl;
        }

        function handBrowseList(boardId) {
            return store.cardsInZone(boardId || store.activeBoardId(), Z.HAND);
        }

        function stepHandPreview(dir) {
            if (!previewCardId) return;
            var found = store.findCard(previewCardId);
            if (!found || found.card.zone !== Z.HAND) return;
            var list = handBrowseList(found.boardId);
            if (!list.length) return;
            var idx = -1;
            var i;
            for (i = 0; i < list.length; i++) {
                if (list[i].id === previewCardId) { idx = i; break; }
            }
            if (idx < 0) return;
            var next = list[(idx + dir + list.length) % list.length];
            if (next) showPreview(next, opts.library, null, null, true);
        }

        function positionPreview(clientX, clientY) {
            var el = ensurePreview();
            if (!finePointer || el.classList.contains('cp-preview-pop--sheet')) {
                el.style.left = '0';
                el.style.top = '0';
                el.style.transform = 'none';
                return;
            }
            var sheet = el.querySelector('.cp-preview-sheet') || el;
            var w = sheet.offsetWidth || 360;
            var h = sheet.offsetHeight || 504;
            var pad = 16;
            var x;
            var y;
            if (clientX == null || clientY == null) {
                el.style.left = '50%';
                el.style.top = '50%';
                el.style.transform = 'translate(-50%, -50%)';
                return;
            }
            x = clientX + 28;
            y = clientY - h * 0.55;
            if (x + w > window.innerWidth - pad) x = clientX - w - 28;
            if (x < pad) x = pad;
            if (y < pad) y = pad;
            if (y + h > window.innerHeight - pad) y = window.innerHeight - h - pad;
            el.style.left = Math.round(x) + 'px';
            el.style.top = Math.round(y) + 'px';
            el.style.transform = 'none';
        }

        function hidePreview() {
            clearTimeout(hoverLeaveTimer);
            hoverLeaveTimer = null;
            hoverCardId = null;
            previewCardId = null;
            clearPendingTap();
            var el = ensurePreview();
            el.hidden = true;
            el.classList.remove('is-visible', 'cp-preview-pop--sheet');
        }

        function showPreview(card, lib, clientX, clientY, asSheet) {
            if (!card) return;
            var useSheet = asSheet || !finePointer;
            var el = ensurePreview();
            var img = el.querySelector('img');
            var actions = el.querySelector('.cp-preview-actions');
            var st = store.getState();
            var found = store.findCard(card.id);
            var hideFace = !!(found && st.localSeat && !store.canEdit(found.boardId) && card.zone === Z.HAND);
            var canAct = !!(found && store.canEdit(found.boardId));
            hoverCardId = card.id;
            previewCardId = card.id;
            el.hidden = false;
            el.classList.add('is-visible');
            el.classList.toggle('cp-preview-pop--sheet', useSheet);
            if (actions) {
                actions.hidden = !useSheet;
                var z = card.zone;
                var isTapped = ((card.rot || 0) % 180) === 90;
                function setBtn(actName, show, label) {
                    var b = actions.querySelector('[data-preview-act="' + actName + '"]');
                    if (!b) return;
                    b.hidden = !show;
                    if (label) b.textContent = label;
                }
                var canAssaultBtn = !!(combat && found && combat.canAssault(found));
                setBtn('assault', canAssaultBtn);
                setBtn('field', canAct && z !== Z.FIELD, z === Z.HAND ? 'Play to field' : 'To field');
                setBtn('tap', canAct && (z === Z.FIELD || z === Z.TREASURE) && !isTapped);
                setBtn('untap', canAct && (z === Z.FIELD || z === Z.TREASURE) && isTapped);
                setBtn('treasure', canAct && z === Z.HAND, 'Add to Treasure…');
                setBtn('flip', canAct && z === Z.FIELD);
                setBtn('hand', canAct && (z === Z.DISCARD || z === Z.COMMANDER));
                setBtn('discard', canAct && (z === Z.HAND || z === Z.FIELD || z === Z.TREASURE));
                setBtn('actions', canAct);
            }
            var nav = el.querySelector('.cp-preview-nav');
            var meta = el.querySelector('#cpPreviewMeta');
            var inHand = !!(found && found.card.zone === Z.HAND);
            if (nav) nav.hidden = !(useSheet && inHand && handBrowseList(found.boardId).length > 1);
            if (meta) {
                if (useSheet && inHand) {
                    var list = handBrowseList(found.boardId);
                    var n = 0;
                    var j;
                    for (j = 0; j < list.length; j++) {
                        if (list[j].id === card.id) { n = j + 1; break; }
                    }
                    meta.textContent = 'Hand · ' + n + ' / ' + list.length;
                    meta.hidden = false;
                } else if (useSheet) {
                    meta.textContent = (card.zone || 'card').replace(/^./, function (c) { return c.toUpperCase(); });
                    meta.hidden = false;
                } else {
                    meta.hidden = true;
                }
            }
            hideActionMenu();
            positionPreview(useSheet ? null : clientX, useSheet ? null : clientY);
            if (hideFace || card.faceDown) {
                img.src = 'assets/cards/Card%20Back.png';
                return;
            }
            var req = ++previewReq;
            var previewFn = lib.getPreviewUrl || lib.getFaceUrl;
            previewFn.call(lib, card.libId).then(function (url) {
                if (req !== previewReq || hoverCardId !== card.id) return;
                img.src = url;
                positionPreview(useSheet ? null : clientX, useSheet ? null : clientY);
            });
        }

        function onCardPointerEnter(ev) {
            if (!finePointer || drag) return;
            if (ev.pointerType && ev.pointerType !== 'mouse') return;
            var cardEl = ev.target.closest && ev.target.closest('.cp-card-on-field');
            if (!cardEl) return;
            if (ev.relatedTarget && cardEl.contains(ev.relatedTarget)) return;
            var found = store.findCard(cardEl.dataset.cpInstanceId);
            if (!found) return;
            clearTimeout(hoverLeaveTimer);
            hoverLeaveTimer = null;
            showPreview(found.card, opts.library, ev.clientX, ev.clientY);
        }

        function onCardPointerMoveHover(ev) {
            if (!finePointer || drag || !hoverCardId) return;
            if (ev.pointerType && ev.pointerType !== 'mouse') return;
            var found = cardFromTarget(ev.target);
            if (!found) return;
            if (found.card.id !== hoverCardId) {
                showPreview(found.card, opts.library, ev.clientX, ev.clientY);
                return;
            }
            positionPreview(ev.clientX, ev.clientY);
        }

        function onCardPointerLeave(ev) {
            if (!finePointer) return;
            var cardEl = ev.target.closest && ev.target.closest('.cp-card-on-field');
            if (!cardEl) return;
            if (ev.relatedTarget && cardEl.contains(ev.relatedTarget)) return;
            var nextCard = ev.relatedTarget && ev.relatedTarget.closest && ev.relatedTarget.closest('.cp-card-on-field');
            if (nextCard) return;
            clearTimeout(hoverLeaveTimer);
            hoverLeaveTimer = setTimeout(function () {
                hoverLeaveTimer = null;
                if (!drag) hidePreview();
            }, 140);
        }

        function ensureActionMenu() {
            if (actionEl) return actionEl;
            actionEl = document.createElement('div');
            actionEl.className = 'cp-action-menu';
            actionEl.hidden = true;
            actionEl.innerHTML =
                '<button type="button" data-act="assault">Assault</button>' +
                '<button type="button" data-act="flip">Flip</button>' +
                '<button type="button" data-act="tap">Tap</button>' +
                '<button type="button" data-act="untap">Untap</button>' +
                '<button type="button" data-act="hand">To hand</button>' +
                '<button type="button" data-act="field">To field</button>' +
                '<button type="button" data-act="treasure">Treasure</button>' +
                '<button type="button" data-act="discard">Discard</button>' +
                '<button type="button" data-act="deck">To deck</button>' +
                '<button type="button" data-act="close">Close</button>';
            document.body.appendChild(actionEl);
            actionEl.addEventListener('click', function (ev) {
                var btn = ev.target.closest('[data-act]');
                if (!btn) return;
                var act = btn.getAttribute('data-act');
                var st = store.getState();
                if (act === 'close' || !st.selectedId) {
                    hideActionMenu();
                    return;
                }
                if (act === 'assault') {
                    var aid = st.selectedId;
                    hideActionMenu();
                    beginAssault(aid);
                    return;
                }
                runAction(st.selectedId, act);
            });
            return actionEl;
        }

        function syncActionMenuAssault() {
            if (!actionEl || actionEl.hidden) return;
            var btn = actionEl.querySelector('[data-act="assault"]');
            if (!btn) return;
            var st = store.getState();
            var found = st.selectedId ? store.findCard(st.selectedId) : null;
            var show = !!(combat && found && combat.canAssault(found));
            btn.hidden = !show;
        }

        function ensureAssaultBanner() {
            if (assaultBannerEl) return assaultBannerEl;
            assaultBannerEl = document.createElement('div');
            assaultBannerEl.className = 'cp-assault-banner';
            assaultBannerEl.hidden = true;
            assaultBannerEl.innerHTML =
                '<p class="cp-assault-banner-text">Select an enemy to Assault</p>' +
                '<button type="button" class="cp-btn" data-assault-cancel="1">Cancel</button>';
            var host = document.querySelector('.cp-panel-play') || document.body;
            host.appendChild(assaultBannerEl);
            assaultBannerEl.addEventListener('click', function (ev) {
                if (ev.target.closest('[data-assault-cancel]')) cancelAssault();
            });
            return assaultBannerEl;
        }

        function syncAssaultHighlights() {
            if (!view || !view.setAssaultHighlights) return;
            if (!assaultMode || !combat) {
                view.setAssaultHighlights(null, []);
                return;
            }
            var targets = combat.validAssaultTargets(
                (store.findCard(assaultMode.attackerId) || {}).boardId || store.activeBoardId()
            );
            view.setAssaultHighlights(
                assaultMode.attackerId,
                targets.map(function (t) { return t.card.id; })
            );
        }

        function beginAssault(attackerId) {
            if (!combat) {
                onStatus('Combat is not ready');
                return;
            }
            if (store.isMatchOver && store.isMatchOver()) {
                onStatus('Match is over');
                return;
            }
            var found = store.findCard(attackerId);
            if (!found || !combat.canAssault(found)) {
                onStatus('That unit cannot Assault right now');
                return;
            }
            var targets = combat.validAssaultTargets(found.boardId);
            if (!targets.length) {
                onStatus('No valid enemy targets');
                return;
            }
            assaultMode = { attackerId: attackerId };
            store.select(attackerId, found.boardId);
            hideActionMenu();
            hidePreview();
            var banner = ensureAssaultBanner();
            banner.hidden = false;
            var name = combat.cardInfo(found.card.libId).name;
            var text = banner.querySelector('.cp-assault-banner-text');
            if (text) text.textContent = name + ' — tap an enemy Unit, Holding, or Commander';
            syncAssaultHighlights();
            onStatus('Assault: select a target (Esc to cancel)');
        }

        function cancelAssault() {
            if (!assaultMode) return;
            assaultMode = null;
            if (assaultBannerEl) assaultBannerEl.hidden = true;
            syncAssaultHighlights();
            onStatus('Assault cancelled');
        }

        function completeAssault(targetId) {
            if (!assaultMode || !combat) return false;
            var attackerId = assaultMode.attackerId;
            var result = combat.assault(attackerId, targetId, { autoProtect: true });
            assaultMode = null;
            if (assaultBannerEl) assaultBannerEl.hidden = true;
            syncAssaultHighlights();
            if (!result || !result.ok) {
                onStatus(result && result.reason === 'invalid-target'
                    ? 'Not a valid Assault target'
                    : 'Assault failed');
                return false;
            }
            return true;
        }

        function tryAssaultTargetTap(found) {
            if (!assaultMode || !found) return false;
            if (found.card.id === assaultMode.attackerId) {
                cancelAssault();
                return true;
            }
            var att = store.findCard(assaultMode.attackerId);
            if (!att) {
                cancelAssault();
                return true;
            }
            var enemy = combat.enemyBoardId(att.boardId);
            if (found.boardId !== enemy) {
                onStatus('Pick an enemy card to Assault');
                return true;
            }
            completeAssault(found.card.id);
            return true;
        }

        function ensureTreasureBanner() {
            if (treasureBannerEl) return treasureBannerEl;
            treasureBannerEl = document.createElement('div');
            treasureBannerEl.className = 'cp-assault-banner cp-treasure-banner';
            treasureBannerEl.hidden = true;
            treasureBannerEl.innerHTML =
                '<p class="cp-assault-banner-text">Discard a hand card to bank Treasure</p>' +
                '<button type="button" class="cp-btn" data-treasure-cancel="1">Cancel</button>';
            var host = document.querySelector('.cp-panel-play') || document.body;
            host.appendChild(treasureBannerEl);
            treasureBannerEl.addEventListener('click', function (ev) {
                if (ev.target.closest('[data-treasure-cancel]')) cancelTreasureBank();
            });
            return treasureBannerEl;
        }

        function beginTreasureBank(bankId) {
            if (assaultMode) cancelAssault();
            var found = store.findCard(bankId);
            if (!found) {
                onStatus('Card not found');
                return;
            }
            if (store.isMatchOver && store.isMatchOver()) {
                onStatus('Match is over');
                return;
            }
            if (!store.canEdit(found.boardId)) {
                onStatus('Wait for your turn to bank Treasure');
                return;
            }
            if (found.card.zone !== Z.HAND) {
                onStatus('Only cards in hand can be played as Treasure');
                return;
            }
            /* Named Wealth card "Treasure" skips the discard cost (enters Exhausted). */
            if (combat && combat.cardInfo(found.card.libId).isFreeTreasure) {
                hideActionMenu();
                hidePreview();
                combat.bankFreeTreasure(bankId);
                return;
            }
            var hand = store.cardsInZone(found.boardId, Z.HAND);
            if (hand.length < 2) {
                onStatus('Need another hand card to discard before banking Treasure');
                return;
            }
            treasureMode = { bankId: bankId, boardId: found.boardId };
            store.select(bankId, found.boardId);
            hideActionMenu();
            hidePreview();
            clearTapMemory();
            var banner = ensureTreasureBanner();
            banner.hidden = false;
            var text = banner.querySelector('.cp-assault-banner-text');
            var bankName = (opts.library && opts.library.displayName)
                ? opts.library.displayName(found.card.libId)
                : 'card';
            if (text) {
                text.textContent = 'Discard a hand card to bank “' + bankName + '” as Treasure';
            }
            if (view && view.setTreasureBankHighlights) {
                view.setTreasureBankHighlights(bankId, hand.filter(function (c) {
                    return c.id !== bankId;
                }).map(function (c) { return c.id; }));
            }
            onStatus('Now tap a different hand card to discard');
        }

        function cancelTreasureBank() {
            if (!treasureMode) return;
            treasureMode = null;
            if (treasureBannerEl) treasureBannerEl.hidden = true;
            if (view && view.setTreasureBankHighlights) view.setTreasureBankHighlights(null, []);
            onStatus('Treasure bank cancelled');
        }

        function completeTreasureBank(discardId) {
            if (!treasureMode) return false;
            var bankId = treasureMode.bankId;
            var boardId = treasureMode.boardId;
            if (discardId === bankId) {
                onStatus('Discard a different card than the one you are banking');
                return true;
            }
            var discardFound = store.findCard(discardId);
            var bankFound = store.findCard(bankId);
            if (!discardFound || !bankFound) {
                cancelTreasureBank();
                return false;
            }
            if (discardFound.boardId !== boardId || discardFound.card.zone !== Z.HAND) {
                onStatus('Discard must be another card from your hand');
                return true;
            }
            if (bankFound.card.zone !== Z.HAND) {
                cancelTreasureBank();
                return false;
            }
            store.moveCard(discardId, { zone: Z.DISCARD });
            if (sfx && sfx.discard) sfx.discard();
            store.moveCard(bankId, { zone: Z.TREASURE, rot: 0 });
            if (sfx && sfx.place) sfx.place();
            treasureMode = null;
            if (treasureBannerEl) treasureBannerEl.hidden = true;
            if (view && view.setTreasureBankHighlights) view.setTreasureBankHighlights(null, []);
            onStatus('Discarded 1 · banked 1 Treasure');
            return true;
        }

        function tryTreasureDiscardTap(found) {
            if (!treasureMode || !found) return false;
            if (found.card.id === treasureMode.bankId) {
                /* Banked card is disabled; keep treasure mode active. */
                onStatus('That card is being banked — tap a different hand card to discard');
                return true;
            }
            if (found.boardId !== treasureMode.boardId || found.card.zone !== Z.HAND) {
                onStatus('Discard must be from your hand');
                return true;
            }
            return completeTreasureBank(found.card.id);
        }

        function hideActionMenu() {
            ensureActionMenu().hidden = true;
        }

        function showActionMenu(clientX, clientY) {
            var el = ensureActionMenu();
            el.hidden = false;
            syncActionMenuAssault();
            var st = store.getState();
            var found = st.selectedId ? store.findCard(st.selectedId) : null;
            var treasureBtn = el.querySelector('[data-act="treasure"]');
            if (treasureBtn) {
                treasureBtn.hidden = !(found && found.card.zone === Z.HAND && store.canEdit(found.boardId));
                treasureBtn.textContent = 'Add to Treasure…';
            }
            el.style.left = '0px';
            el.style.top = '0px';
            var menuW = el.offsetWidth || 200;
            var menuH = el.offsetHeight || 320;
            var pad = 10;
            var x = Math.min(window.innerWidth - menuW - pad, Math.max(pad, clientX - 12));
            var y = Math.min(window.innerHeight - menuH - pad, Math.max(pad, clientY - 12));
            el.style.left = Math.round(x) + 'px';
            el.style.top = Math.round(y) + 'px';
        }

        function noteEnteredPlay(instanceId) {
            if (combat && combat.markEntered) combat.markEntered(instanceId);
        }

        function fieldEnterPatch(libId, x, y) {
            var patch = { zone: Z.FIELD, x: x, y: y, rot: 0 };
            if (combat && combat.cardInfo(libId).isQuest) {
                patch.rot = combat.questEnterRotation();
            }
            return patch;
        }

        function runAction(instanceId, act) {
            var found = store.findCard(instanceId);
            if (!found || !store.canEdit(found.boardId)) return;
            var c = found.card;
            if (act === 'assault') {
                hideActionMenu();
                beginAssault(instanceId);
                return;
            }
            if (act === 'flip') {
                store.moveCard(instanceId, { faceDown: !c.faceDown });
                sfx.flip();
            } else if (act === 'tap') {
                store.moveCard(instanceId, { rot: ((c.rot || 0) + 90) % 360 });
                sfx.place();
            } else if (act === 'untap') {
                store.moveCard(instanceId, { rot: 0 });
                sfx.place();
            } else if (act === 'hand') {
                store.moveCard(instanceId, { zone: Z.HAND });
                sfx.draw();
            } else if (act === 'field') {
                var place = autoPlaceFieldPoint(found.boardId, instanceId);
                var wasOffField = c.zone !== Z.FIELD;
                var playPatch = wasOffField
                    ? fieldEnterPatch(c.libId, place.x, place.y)
                    : { zone: Z.FIELD, x: place.x, y: place.y };
                store.moveCard(instanceId, playPatch);
                if (wasOffField) noteEnteredPlay(instanceId);
                sfx.place();
            } else if (act === 'treasure') {
                hideActionMenu();
                beginTreasureBank(instanceId);
                return;
            } else if (act === 'discard') {
                store.moveCard(instanceId, { zone: Z.DISCARD });
                sfx.discard();
            } else if (act === 'deck') {
                store.returnToDeck(instanceId, true);
                sfx.place();
            }
            hideActionMenu();
        }

        function boardFromEventTarget(t) {
            var field = t && t.closest && t.closest('.cp-field');
            if (!field) return store.activeBoardId();
            return field.id === 'cpPlayingFieldP2' ? 'p2' : 'p1';
        }

        function cardFromTarget(t) {
            var el = t && t.closest && t.closest('.cp-card-on-field');
            if (!el) return null;
            return store.findCard(el.dataset.cpInstanceId);
        }

        function clearLongPress() {
            if (longPressTimer) {
                clearTimeout(longPressTimer);
                longPressTimer = null;
            }
        }

        function onPointerDown(ev) {
            refreshPointerMode(ev);
            var boardId = boardFromEventTarget(ev.target);

            /* Assault / Treasure target modes: tap cards or empty field to cancel. */
            if (assaultMode || treasureMode) {
                var pickCard = cardFromTarget(ev.target);
                /* Treasury candidate is greyed out / non-interactive — ignore. */
                if (treasureMode && pickCard && pickCard.card.id === treasureMode.bankId) {
                    onStatus('That card is being banked — tap a different hand card to discard');
                    if (ev.pointerType === 'touch') {
                        try { ev.preventDefault(); } catch (eBank) { /* ignore */ }
                    }
                    return;
                }
                if (!pickCard && !ev.target.closest('.cp-card-on-field')) {
                    if (assaultMode) cancelAssault();
                    if (treasureMode) cancelTreasureBank();
                    return;
                }
                drag = {
                    kind: assaultMode ? 'assault-pick' : 'treasure-pick',
                    boardId: pickCard ? pickCard.boardId : boardId,
                    cardId: pickCard ? pickCard.card.id : null,
                    startX: ev.clientX,
                    startY: ev.clientY,
                    moved: false,
                    pointerId: ev.pointerId
                };
                if (ev.pointerType === 'touch') {
                    try { ev.preventDefault(); } catch (eA) { /* ignore */ }
                }
                return;
            }

            if (!store.canEdit(boardId) && !ev.target.closest('.cp-card-on-field')) return;

            var drawZone = ev.target.closest('.cp-draw-zone');
            if (drawZone && store.canEdit(boardId)) {
                if (ev.button === 2) {
                    ev.preventDefault();
                    openDeckSearch(boardId);
                    return;
                }
                drag = {
                    kind: 'deck',
                    boardId: boardId,
                    startX: ev.clientX,
                    startY: ev.clientY,
                    moved: false,
                    pointerId: ev.pointerId
                };
                try { drawZone.setPointerCapture(ev.pointerId); } catch (e1) { /* ignore */ }
                return;
            }

            if (ev.target.closest('.cp-discard-zone') && !ev.target.closest('.cp-card-on-field') && store.canEdit(boardId)) {
                openDiscardSearch(boardId);
                return;
            }
            if (ev.target.closest('.cp-treasure-zone') && !ev.target.closest('.cp-card-on-field') && store.canEdit(boardId)) {
                openTreasureModal(boardId);
                return;
            }

            var found = cardFromTarget(ev.target);
            if (!found) {
                clearPendingTap();
                lastTapCardId = null;
                store.select(null, null);
                hideActionMenu();
                hidePreview();
                return;
            }
            if (!store.canEdit(found.boardId)) {
                /* Opponent / off-turn: tap handled on pointerup (inspect only). */
                drag = {
                    kind: 'inspect',
                    boardId: found.boardId,
                    cardId: found.card.id,
                    startX: ev.clientX,
                    startY: ev.clientY,
                    moved: false,
                    pointerId: ev.pointerId
                };
                if (ev.pointerType === 'touch') {
                    try { ev.preventDefault(); } catch (eInspect) { /* ignore */ }
                }
                return;
            }

            store.select(found.card.id, found.boardId);
            var el = view.getCardEl(found.card.id);
            if (view.setDraggingId) view.setDraggingId(found.card.id);
            drag = {
                kind: 'card',
                boardId: found.boardId,
                cardId: found.card.id,
                fromZone: found.card.zone,
                startX: ev.clientX,
                startY: ev.clientY,
                origX: found.card.x,
                origY: found.card.y,
                moved: false,
                pointerId: ev.pointerId,
                el: el
            };
            if (el) {
                var field = el.closest('.cp-field') || (view.boardEls(found.boardId) || {}).field;
                if (field && el.parentNode !== field) field.appendChild(el);
                el.classList.add('cp-card-dragging');
                el.style.zIndex = '5000';
                var wrap = el.closest('.cp-field-wrap');
                if (wrap) wrap.classList.add('cp-wrap-dragging');
                drag.wrap = wrap;
                try { el.setPointerCapture(ev.pointerId); } catch (e2) { /* ignore */ }
            }

            clearLongPress();
            longPressFired = false;
            /* Desktop: long-press opens actions. Mobile uses double-tap instead. */
            if (finePointer) {
                longPressTimer = setTimeout(function () {
                    longPressTimer = null;
                    if (!drag || drag.moved) return;
                    longPressFired = true;
                    hidePreview();
                    if (found.card.zone === Z.TREASURE) {
                        store.moveCard(found.card.id, { rot: ((found.card.rot || 0) + 90) % 360 });
                        sfx.place();
                        return;
                    }
                    showActionMenu(ev.clientX, ev.clientY);
                }, 480);
            }
            if (ev.pointerType === 'touch') {
                try { ev.preventDefault(); } catch (e3) { /* ignore */ }
            }
        }

        function clearTapMemory() {
            clearPendingTap();
            lastTapCardId = null;
            lastTapAt = 0;
        }

        function openCardActions(found, clientX, clientY) {
            if (!found || !store.canEdit(found.boardId)) return;
            store.select(found.card.id, found.boardId);
            if (found.card.zone === Z.TREASURE) {
                store.moveCard(found.card.id, { rot: ((found.card.rot || 0) + 90) % 360 });
                sfx.place();
                return;
            }
            showActionMenu(clientX, clientY);
        }

        function isDoubleTapFor(cardId) {
            return !!cardId && lastTapCardId === cardId && (Date.now() - lastTapAt) <= DOUBLE_TAP_MS;
        }

        function tryConsumeDoubleTapFromPreview(clientX, clientY) {
            if (finePointer || !previewCardId || !isDoubleTapFor(previewCardId)) return false;
            var found = store.findCard(previewCardId);
            clearTapMemory();
            hidePreview();
            if (!found || !store.canEdit(found.boardId)) return true;
            openCardActions(
                found,
                clientX != null ? clientX : lastTapX,
                clientY != null ? clientY : lastTapY
            );
            return true;
        }

        function handleMobileCardTap(found, clientX, clientY) {
            if (!found) return;
            clearPendingTap();
            if (isDoubleTapFor(found.card.id)) {
                clearTapMemory();
                hidePreview();
                openCardActions(found, clientX, clientY);
                return;
            }
            lastTapCardId = found.card.id;
            lastTapAt = Date.now();
            lastTapX = clientX;
            lastTapY = clientY;
            /* Show inspect right away; a quick second tap (often on the dimmer) opens actions. */
            showPreview(found.card, opts.library, clientX, clientY, true);
        }

        function onPointerMove(ev) {
            if (!drag) return;
            var dx = ev.clientX - drag.startX;
            var dy = ev.clientY - drag.startY;
            var moveThresh = finePointer ? 36 : 20;
            if (!drag.moved && (dx * dx + dy * dy) > moveThresh) {
                drag.moved = true;
                clearLongPress();
                clearPendingTap();
                lastTapCardId = null;
                hideActionMenu();
                hidePreview();
                hoverCardId = null;
            }
            if (!drag.moved) return;
            if (ev.pointerType === 'touch') {
                try { ev.preventDefault(); } catch (e4) { /* ignore */ }
            }

            if (drag.kind === 'card' && drag.el) {
                var pt = view.fieldPointFromClient(drag.boardId, ev.clientX, ev.clientY);
                /* Follow the pointer freely while dragging; clamp only on drop. */
                drag.el.style.left = Math.max(0, pt.x - 30) + 'px';
                drag.el.style.top = Math.max(0, pt.y - 42) + 'px';
                drag.el.style.zIndex = '5000';
                highlightDrop(drag.boardId, resolveDropZone(drag.boardId, ev.clientX, ev.clientY, drag));
            } else if (drag.kind === 'deck') {
                var b = view.boardEls(drag.boardId);
                if (b.ghost) {
                    b.ghost.classList.add('is-visible');
                    b.ghost.style.left = (ev.clientX - 28) + 'px';
                    b.ghost.style.top = (ev.clientY - 40) + 'px';
                }
                highlightDrop(drag.boardId, view.hitZone(drag.boardId, ev.clientX, ev.clientY));
            }
        }

        /**
         * Hand rail is tall; an upward drag from hand should play to field
         * even if the pointer is still overlapping the hand hitbox.
         */
        function resolveDropZone(boardId, clientX, clientY, dragCtx) {
            var zone = view.hitZone(boardId, clientX, clientY);
            if (!dragCtx || dragCtx.fromZone !== Z.HAND) return zone;
            if (zone !== Z.HAND) return zone;
            var lift = finePointer ? 36 : 24;
            var upward = dragCtx.startY - clientY;
            if (upward < lift) return zone;
            var b = view.boardEls(boardId);
            var hand = b.handZone && b.handZone.getBoundingClientRect();
            if (!hand) return Z.FIELD;
            /* Most of the hand rail counts as exiting onto the battlefield once lifted. */
            var exitFrac = finePointer ? 0.5 : 0.72;
            if (clientY < hand.top + hand.height * exitFrac) return Z.FIELD;
            return zone;
        }

        function fieldCardSize(boardId) {
            var cardW = 64;
            var cardH = 90;
            try {
                var b = view.boardEls(boardId);
                var cs = b.field && window.getComputedStyle(b.field);
                if (cs) {
                    var cw = parseFloat(cs.getPropertyValue('--cp-card-field-w'));
                    if (cw > 0) {
                        cardW = cw;
                        cardH = cw * 1.4;
                    }
                }
            } catch (e) { /* ignore */ }
            return { w: cardW, h: cardH };
        }

        /**
         * Clamp a pixel drop into the playable area, then return 0–1 norms
         * so the same relative spot appears on every device size.
         */
        function clampFieldPoint(boardId, x, y) {
            var play = view.playRect ? view.playRect(boardId) : null;
            var size = fieldCardSize(boardId);
            var maxX = play ? Math.max(0, play.width - size.w) : x;
            var maxY = play ? Math.max(0, play.height - size.h) : y;
            var px = Math.max(0, Math.min(x, maxX));
            var py = Math.max(0, Math.min(y, maxY));
            if (view.toNorm) return view.toNorm(boardId, px, py);
            return { x: px, y: py };
        }

        /**
         * Snap a field drop into one of two tidy lanes (Front / Back), OR tuck
         * neatly underneath an existing card (e.g. placing a Unit under a Holding).
         */
        function snapFieldPoint(boardId, x, y, ignoreCardId) {
            var play = view.playRect ? view.playRect(boardId) : null;
            if (!play || !view.fromNorm || !view.toNorm) return clampFieldPoint(boardId, x, y);
            var size = fieldCardSize(boardId);
            var maxX = Math.max(0, play.width - size.w);
            var maxY = Math.max(0, play.height - size.h);
            var px = Math.max(0, Math.min(x, maxX));
            var py = Math.max(0, Math.min(y, maxY));

            /* 1. Check if dropped near an existing field card → tuck underneath it. */
            var existing = store.cardsInZone(boardId, Z.FIELD);
            var bestTarget = null;
            var bestDist = Infinity;
            existing.forEach(function (c) {
                if (c.id === ignoreCardId) return;
                var pos = view.fromNorm(boardId, c.x || 0, c.y || 0);
                var dx = Math.abs(px - pos.x);
                var dy = Math.abs(py - pos.y);
                if (dx < size.w * 0.65 && dy < size.h * 0.75) {
                    var dist = dx + dy;
                    if (dist < bestDist) {
                        bestDist = dist;
                        bestTarget = pos;
                    }
                }
            });
            if (bestTarget) {
                var tuckStep = Math.max(22, Math.round(size.h * 0.28));
                var tuckX = Math.max(0, Math.min(bestTarget.x, maxX));
                var tuckY = Math.max(0, Math.min(bestTarget.y + tuckStep, maxY));
                return view.toNorm(boardId, tuckX, tuckY);
            }

            /* 2. Otherwise snap to Front or Back lane + horizontal slot. */
            var frontY = Math.max(6, Math.min(maxY, Math.round(play.height * 0.08)));
            var backY = Math.max(frontY, Math.min(maxY, Math.round(play.height * 0.52)));
            var laneY = (Math.abs(py - frontY) <= Math.abs(py - backY)) ? frontY : backY;

            var padX = 8;
            var stepX = Math.max(size.w + 8, 48);
            var col = Math.max(0, Math.round((px - padX) / stepX));
            var snapX = Math.max(0, Math.min(padX + col * stepX, maxX));
            return view.toNorm(boardId, snapX, laneY);
        }

        /** Pick the next open slot in Front (then Back) lane for 1-tap Play to field. */
        function autoPlaceFieldPoint(boardId, ignoreCardId) {
            var play = view.playRect ? view.playRect(boardId) : null;
            if (!play || !view.fromNorm || !view.toNorm) return { x: 0.12, y: 0.1 };
            var size = fieldCardSize(boardId);
            var maxX = Math.max(0, play.width - size.w);
            var maxY = Math.max(0, play.height - size.h);
            var padX = 8;
            var stepX = Math.max(size.w + 8, 48);
            var cols = Math.max(1, Math.floor((play.width - padX) / stepX));
            var rows = [
                Math.max(6, Math.min(maxY, Math.round(play.height * 0.08))),
                Math.max(6, Math.min(maxY, Math.round(play.height * 0.52)))
            ];
            var existing = store.cardsInZone(boardId, Z.FIELD).filter(function (c) { return c.id !== ignoreCardId; });
            var r;
            var col;
            for (r = 0; r < rows.length; r++) {
                for (col = 0; col < cols; col++) {
                    var sx = Math.min(maxX, padX + col * stepX);
                    var sy = rows[r];
                    var occupied = existing.some(function (c) {
                        var pos = view.fromNorm(boardId, c.x || 0, c.y || 0);
                        return Math.abs(pos.x - sx) < size.w * 0.55 && Math.abs(pos.y - sy) < size.h * 0.55;
                    });
                    if (!occupied) return view.toNorm(boardId, sx, sy);
                }
            }
            return view.toNorm(boardId, padX, rows[0]);
        }

        function highlightDrop(boardId, zone) {
            var b = view.boardEls(boardId);
            [b.handZone, b.treasureZone, b.discardZone, b.drawZone, b.commanderZone].forEach(function (z) {
                if (z) z.classList.remove('cp-drop-target', 'cp-drop-target--active');
            });
            var el = null;
            if (zone === Z.HAND) el = b.handZone;
            else if (zone === Z.TREASURE) el = b.treasureZone;
            else if (zone === Z.DISCARD) el = b.discardZone;
            else if (zone === 'deck') el = b.drawZone;
            else if (zone === Z.COMMANDER) el = b.commanderZone;
            if (el) {
                el.classList.add('cp-drop-target', 'cp-drop-target--active');
            }
        }

        function clearHighlights(boardId) {
            var b = view.boardEls(boardId);
            [b.handZone, b.treasureZone, b.discardZone, b.drawZone, b.commanderZone].forEach(function (z) {
                if (z) z.classList.remove('cp-drop-target', 'cp-drop-target--active');
            });
            if (b.ghost) b.ghost.classList.remove('is-visible');
        }

        function onPointerUp(ev) {
            clearLongPress();
            if (!drag) return;
            var d = drag;
            drag = null;
            if (view.setDraggingId) view.setDraggingId(null);
            clearHighlights(d.boardId);
            if (d.el) d.el.classList.remove('cp-card-dragging');
            if (d.wrap) d.wrap.classList.remove('cp-wrap-dragging');

            if (d.kind === 'assault-pick') {
                /* Complete even if the finger moved slightly — otherwise taps feel dead. */
                if (!d.cardId) {
                    cancelAssault();
                    return;
                }
                var pick = store.findCard(d.cardId);
                if (!tryAssaultTargetTap(pick)) cancelAssault();
                return;
            }

            if (d.kind === 'treasure-pick') {
                if (!d.cardId) {
                    cancelTreasureBank();
                    return;
                }
                var tPick = store.findCard(d.cardId);
                if (!tryTreasureDiscardTap(tPick)) cancelTreasureBank();
                return;
            }

            if (d.kind === 'inspect') {
                if (!d.moved) {
                    var inspectCard = store.findCard(d.cardId);
                    if (assaultMode && tryAssaultTargetTap(inspectCard)) return;
                    if (treasureMode && tryTreasureDiscardTap(inspectCard)) return;
                    if (!finePointer) handleMobileCardTap(inspectCard, ev.clientX, ev.clientY);
                    else if (inspectCard) showPreview(inspectCard.card, opts.library, ev.clientX, ev.clientY, false);
                }
                return;
            }

            if (d.kind === 'deck') {
                if (!d.moved) {
                    var drawn = store.drawToHand(d.boardId, 1);
                    if (drawn.length) sfx.draw();
                    else onStatus('Deck is empty');
                } else {
                    var zone = view.hitZone(d.boardId, ev.clientX, ev.clientY);
                    var pt = view.fieldPointFromClient(d.boardId, ev.clientX, ev.clientY);
                    if (zone === Z.HAND) {
                        store.drawToHand(d.boardId, 1);
                        sfx.draw();
                    } else {
                        var place = clampFieldPoint(d.boardId, Math.max(0, pt.x - 30), Math.max(0, pt.y - 42));
                        var card = store.drawToField(d.boardId, place.x, place.y);
                        if (card) {
                            if (zone === Z.TREASURE) store.moveCard(card.id, { zone: Z.TREASURE });
                            else if (zone === Z.DISCARD) store.moveCard(card.id, { zone: Z.DISCARD });
                            sfx.place();
                        } else onStatus('Deck is empty');
                    }
                }
                return;
            }

            if (d.kind === 'card') {
                if (!d.moved) {
                    var found = store.findCard(d.cardId);
                    if (!found) return;
                    if (longPressFired) {
                        longPressFired = false;
                        return;
                    }
                    if (!finePointer) {
                        /* Mobile: tap = large card, double-tap = actions. */
                        handleMobileCardTap(found, ev.clientX, ev.clientY);
                    } else {
                        showPreview(found.card, opts.library, ev.clientX, ev.clientY, false);
                    }
                    return;
                }
                var dropZone = resolveDropZone(d.boardId, ev.clientX, ev.clientY, d);
                var dropPt = view.fieldPointFromClient(d.boardId, ev.clientX, ev.clientY);
                if (dropZone === 'deck') {
                    store.returnToDeck(d.cardId, true);
                    sfx.place();
                } else if (dropZone === Z.HAND) {
                    store.moveCard(d.cardId, { zone: Z.HAND });
                    sfx.draw();
                } else if (dropZone === Z.TREASURE) {
                    if (d.fromZone === Z.HAND) {
                        beginTreasureBank(d.cardId);
                    } else {
                        onStatus('Only hand cards can be played as Treasure (discard another first)');
                    }
                } else if (dropZone === Z.DISCARD) {
                    store.moveCard(d.cardId, { zone: Z.DISCARD });
                    sfx.discard();
                } else if (dropZone === Z.COMMANDER) {
                    store.moveCard(d.cardId, { zone: Z.COMMANDER, isCommander: true });
                    sfx.place();
                } else {
                    var fieldPt = snapFieldPoint(d.boardId, dropPt.x - 30, dropPt.y - 42, d.cardId);
                    var fromZone = d.fromZone;
                    var dropCard = store.findCard(d.cardId);
                    var dropPatch = (fromZone !== Z.FIELD && dropCard)
                        ? fieldEnterPatch(dropCard.card.libId, fieldPt.x, fieldPt.y)
                        : { zone: Z.FIELD, x: fieldPt.x, y: fieldPt.y };
                    store.moveCard(d.cardId, dropPatch);
                    if (fromZone !== Z.FIELD) noteEnteredPlay(d.cardId);
                    sfx.place();
                }
            }
        }

        function onDblClick(ev) {
            /* Mobile double-tap is handled in pointerup → action menu. */
            if (!finePointer) {
                ev.preventDefault();
                return;
            }
            var found = cardFromTarget(ev.target);
            if (!found || !store.canEdit(found.boardId)) return;
            if (found.card.zone === Z.HAND) {
                var pt = view.fieldPointFromClient(found.boardId, ev.clientX, ev.clientY);
                var fieldPt = clampFieldPoint(found.boardId, Math.max(20, pt.x - 30), Math.max(20, pt.y - 42));
                store.moveCard(found.card.id, fieldEnterPatch(found.card.libId, fieldPt.x, fieldPt.y));
                noteEnteredPlay(found.card.id);
                sfx.place();
            } else if (found.card.zone === Z.FIELD) {
                store.moveCard(found.card.id, { faceDown: !found.card.faceDown });
                sfx.flip();
            }
        }

        function onContextMenu(ev) {
            var found = cardFromTarget(ev.target);
            if (found && store.canEdit(found.boardId)) {
                ev.preventDefault();
                store.select(found.card.id, found.boardId);
                if (found.card.zone === Z.TREASURE) {
                    store.moveCard(found.card.id, { rot: ((found.card.rot || 0) + 90) % 360 });
                    sfx.place();
                    hideActionMenu();
                    return;
                }
                showActionMenu(ev.clientX, ev.clientY);
                return;
            }
            var boardId = boardFromEventTarget(ev.target);
            if (ev.target.closest('.cp-draw-zone') && store.canEdit(boardId)) {
                ev.preventDefault();
                openDeckSearch(boardId);
            }
        }

        function onKeyDown(ev) {
            if (ev.key === 'Escape') {
                if (assaultMode) {
                    cancelAssault();
                    return;
                }
                if (treasureMode) {
                    cancelTreasureBank();
                    return;
                }
                store.select(null, null);
                hideActionMenu();
                hidePreview();
                return;
            }
            var st = store.getState();
            if (!st.selectedId) return;
            if (!store.isMyTurn()) return;
            if (ev.key === 'a' || ev.key === 'A') {
                beginAssault(st.selectedId);
                return;
            }
            if (ev.key === 'f' || ev.key === 'F') runAction(st.selectedId, 'flip');
            if (ev.key === 't' || ev.key === 'T') runAction(st.selectedId, 'tap');
        }

        function bind() {
            root.addEventListener('pointerdown', onPointerDown, { passive: false });
            window.addEventListener('pointermove', onPointerMove, { passive: false });
            window.addEventListener('pointerup', onPointerUp);
            window.addEventListener('pointercancel', onPointerUp);
            root.addEventListener('dblclick', onDblClick);
            root.addEventListener('contextmenu', onContextMenu);
            window.addEventListener('keydown', onKeyDown);
            if (finePointer) {
                root.addEventListener('pointerover', onCardPointerEnter);
                root.addEventListener('pointerout', onCardPointerLeave);
                root.addEventListener('pointermove', onCardPointerMoveHover);
            }
            document.addEventListener('pointerdown', function (ev) {
                if (actionEl && !actionEl.hidden && !actionEl.contains(ev.target) && !ev.target.closest('.cp-card-on-field')) {
                    hideActionMenu();
                }
            }, true);
            document.addEventListener('click', function (ev) {
                if (previewEl && !previewEl.hidden && previewEl.classList.contains('cp-preview-pop--sheet')) {
                    if (ev.target.classList.contains('cp-preview-backdrop')) {
                        /* Handled in previewEl click (double-tap vs dismiss). */
                        return;
                    }
                    if (!previewEl.contains(ev.target) && !ev.target.closest('.cp-card-on-field')) {
                        if (tryConsumeDoubleTapFromPreview(ev.clientX, ev.clientY)) return;
                        clearTapMemory();
                        hidePreview();
                    }
                }
            });
        }

        return {
            bind: bind,
            hidePreview: hidePreview,
            hideActionMenu: hideActionMenu,
            showPreview: showPreview,
            runAction: runAction,
            beginAssault: beginAssault,
            cancelAssault: cancelAssault,
            beginTreasureBank: beginTreasureBank,
            cancelTreasureBank: cancelTreasureBank
        };
    }

    global.CardPlayerInteractions = { create: createInteractions };
})(typeof window !== 'undefined' ? window : globalThis);
