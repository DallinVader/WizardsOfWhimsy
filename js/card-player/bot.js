/**
 * Card Player — rules-aware AI bot opponent (Seat 2 / 'p2').
 *
 * Uses shared CardPlayerCombat for Assault, Protect, damage, and attachments.
 */
(function (global) {
    'use strict';

    function createBot(opts) {
        var store = opts.store;
        var library = opts.library;
        var sfx = opts.sfx;
        var combat = opts.combat;
        var buildRandom60 = opts.buildRandom60;
        var onStatus = opts.onStatus || function () {};
        var onModeChange = opts.onModeChange || function () {};

        var active = false;
        var timers = [];
        var lastBotTurnKey = '';
        var Z = store.ZONES;

        function clearTimers() {
            timers.forEach(function (t) { clearTimeout(t); });
            timers = [];
        }

        function later(fn, ms) {
            var id = setTimeout(fn, ms);
            timers.push(id);
            return id;
        }

        function isActive() {
            return active;
        }

        function cardInfo(libId) {
            return combat.cardInfo(libId);
        }

        function effectiveStats(boardId, card) {
            return combat.effectiveStats(boardId, card);
        }

        function isExhausted(card) {
            return combat.isExhausted(card);
        }

        function readyTreasures(boardId) {
            return store.cardsInZone(boardId, Z.TREASURE).filter(function (c) { return !isExhausted(c); });
        }

        function spendTreasure(boardId, amount) {
            var ready = readyTreasures(boardId);
            if (ready.length < amount) return false;
            var i;
            for (i = 0; i < amount; i++) {
                store.moveCard(ready[i].id, { rot: 90 });
            }
            return true;
        }

        function nextBotFieldSlot(preferBackRow) {
            var existing = store.cardsInZone('p2', Z.FIELD);
            var cols = [0.08, 0.26, 0.44, 0.62, 0.78];
            var rows = preferBackRow ? [0.50, 0.14] : [0.14, 0.50];
            var r;
            var c;
            for (r = 0; r < rows.length; r++) {
                for (c = 0; c < cols.length; c++) {
                    var x = cols[c];
                    var y = rows[r];
                    var taken = existing.some(function (card) {
                        return Math.abs((card.x || 0) - x) < 0.12 && Math.abs((card.y || 0) - y) < 0.22;
                    });
                    if (!taken) return { x: x, y: y };
                }
            }
            return { x: 0.12 + Math.random() * 0.6, y: preferBackRow ? 0.50 : 0.14 };
        }

        function findBotAttachmentHost(forEquipment) {
            var field = store.cardsInZone('p2', Z.FIELD);
            var hosts = field.filter(function (c) {
                var info = cardInfo(c.libId);
                if (forEquipment) return info.isUnit || info.isHolding;
                return info.isUnit || info.isHolding;
            });
            if (!hosts.length) return null;
            hosts.sort(function (a, b) {
                var sa = effectiveStats('p2', a);
                var sb = effectiveStats('p2', b);
                var scoreA = (sa.info.isUnit ? 10 : 0) + sa.atk * 2 + sa.remDef;
                var scoreB = (sb.info.isUnit ? 10 : 0) + sb.atk * 2 + sb.remDef;
                return scoreB - scoreA;
            });
            return hosts[0];
        }

        function findBotHoldingSlotForUnit() {
            var field = store.cardsInZone('p2', Z.FIELD);
            var holdings = field.filter(function (c) { return cardInfo(c.libId).isHolding; });
            if (!holdings.length) return null;
            var h = holdings[0];
            var tucked = field.filter(function (c) {
                return c.id !== h.id && Math.abs((c.x || 0) - (h.x || 0)) < 0.06 && (c.y || 0) > (h.y || 0);
            });
            return { x: h.x || 0.1, y: Math.min(0.82, (h.y || 0.5) + 0.18 * (tucked.length + 1)) };
        }

        function enemyTargets() {
            return combat.validAssaultTargets('p2').map(function (t) { return t.card; });
        }

        function resolveBotSpell(card, info) {
            store.moveCard(card.id, { zone: Z.DISCARD, rot: 0 });
            var targets = enemyTargets();
            if (!targets.length) return info.name;
            /* Prefer high-threat enemy Units, then Holdings, then Commander. */
            targets.sort(function (a, b) {
                var sa = effectiveStats('p1', a);
                var sb = effectiveStats('p1', b);
                var scoreA = (sa.info.canAssaultType ? sa.atk * 5 + sa.remDef : 0) +
                    (sa.info.isHolding ? 25 : 0) + (sa.info.isCommander ? 10 : 0);
                var scoreB = (sb.info.canAssaultType ? sb.atk * 5 + sb.remDef : 0) +
                    (sb.info.isHolding ? 25 : 0) + (sb.info.isCommander ? 10 : 0);
                return scoreB - scoreA;
            });
            var target = targets[0];
            var tInfo = cardInfo(target.libId);
            if (/\bdestroy\b/i.test(info.text) && !tInfo.isCommander) {
                combat.discardWithAttachments('p1', target.id);
                if (sfx && sfx.discard) sfx.discard();
                return info.name + ' destroyed ' + tInfo.name;
            }
            if (/\bexhaust\b/i.test(info.text)) {
                store.moveCard(target.id, { rot: 90 });
                return info.name + ' exhausted ' + tInfo.name;
            }
            var dmgMatch = info.text.match(/deal[s]?\s+(\d+)\s+damage/i);
            if (dmgMatch) {
                var dmg = parseInt(dmgMatch[1], 10);
                combat.applyDamage(target.id, dmg);
                var st = effectiveStats('p1', target);
                if (st.maxDef > 0 && (combat.getDamage(target.id) >= st.maxDef) && !tInfo.isCommander) {
                    combat.discardWithAttachments('p1', target.id);
                    if (sfx && sfx.discard) sfx.discard();
                    return info.name + ' dealt ' + dmg + ' dmg & destroyed ' + tInfo.name;
                }
                return info.name + ' dealt ' + dmg + ' dmg to ' + tInfo.name;
            }
            return 'cast ' + info.name;
        }

        function scoreAsDiscard(c, wealth) {
            var info = cardInfo(c.libId);
            var score = 0;
            if (info.isCommander) score += 100;
            if (info.isEquipment && !findBotAttachmentHost(true)) score += 50;
            if (info.cost > wealth + 3) score += 30 + info.cost;
            if (info.isTactic) score += 12;
            if ((info.isUnit || info.isHero) && info.cost <= wealth + 1) score -= 25;
            if (info.isSpell && info.cost <= wealth) score -= 8;
            if (info.isHolding && info.cost <= wealth + 1) score -= 15;
            if (info.isFreeTreasure) score -= 40;
            return score;
        }

        function scoreAsTreasureBank(c, wealth) {
            var info = cardInfo(c.libId);
            var score = 0;
            /* Prefer banking dead cards / high-cost uncastables; keep playable Units/Heroes. */
            if (info.isCommander) score += 90;
            if (info.isEquipment && !findBotAttachmentHost(true)) score += 45;
            if (info.cost > wealth + 2) score += 28 + info.cost;
            if (info.isTactic) score += 14;
            if ((info.isUnit || info.isHero) && info.cost <= wealth + 1) score -= 35;
            if (info.isHolding && info.cost <= wealth) score -= 20;
            if (info.isFreeTreasure) score -= 50;
            if (info.isSpell && /\bdestroy\b|deal[s]?\s+\d+\s+damage/i.test(info.text) && info.cost <= wealth) {
                score -= 18;
            }
            return score;
        }

        /**
         * Rule: any number of Treasures, but each requires discarding a different hand card first.
         * Net: 2 hand cards → 1 Treasure + 1 Discard.
         */
        function botTreasuryPhase() {
            var actions = [];
            /* Named Wealth "Treasure" cards skip the discard cost (enter Exhausted). */
            store.cardsInZone('p2', Z.HAND).slice().forEach(function (c) {
                if (cardInfo(c.libId).isFreeTreasure) {
                    combat.bankFreeTreasure(c.id);
                    actions.push('free Treasure');
                }
            });
            var maxBanks = 3;
            while (maxBanks-- > 0) {
                var hand = store.cardsInZone('p2', Z.HAND);
                if (hand.length < 2) break;
                var wealth = readyTreasures('p2').length;
                /* Stop if we already have enough Wealth for our cheapest playable card. */
                var playableCosts = hand.map(function (c) { return cardInfo(c.libId).cost; })
                    .filter(function (cost) { return cost <= wealth + 1; });
                if (wealth >= 4 && playableCosts.length >= 2 && Math.random() < 0.55) break;

                var bankScored = hand.map(function (c) {
                    return { card: c, score: scoreAsTreasureBank(c, wealth) };
                }).sort(function (a, b) { return b.score - a.score; });
                var bank = bankScored[0];
                if (!bank || bank.score < 8) break;

                var discardScored = hand.filter(function (c) { return c.id !== bank.card.id; })
                    .map(function (c) {
                        return { card: c, score: scoreAsDiscard(c, wealth) };
                    }).sort(function (a, b) { return b.score - a.score; });
                var discard = discardScored[0];
                if (!discard) break;

                store.moveCard(discard.card.id, { zone: Z.DISCARD });
                store.moveCard(bank.card.id, { zone: Z.TREASURE, rot: 0 });
                actions.push('discarded for Treasure');
            }
            if (actions.length) {
                if (sfx && sfx.discard) sfx.discard();
                if (sfx && sfx.place) sfx.place();
                onStatus('Bot banked ' + actions.length + ' Treasure (' +
                    readyTreasures('p2').length + ' ready)');
            }
        }

        function playPriority(info, wealth) {
            /* Curve: board presence first, then buffs, then removal. */
            if (info.isUnit) return 50 + Math.min(info.cost, wealth) * 2 + info.baseAtk;
            if (info.isHero) return 48 + Math.min(info.cost, wealth) * 2 + info.baseAtk;
            if (info.isHolding) return 42 + info.cost;
            if (info.isQuest) return 32 + info.cost;
            if (info.isEquipment) return 38 + info.atkBonus * 4 + info.defBonus * 3;
            if (info.isEnchantment) return 34 + info.atkBonus * 3;
            if (info.isSpell) {
                var removal = /\bdestroy\b|deal[s]?\s+\d+\s+damage/i.test(info.text);
                return (removal ? 36 : 22) + info.cost;
            }
            if (info.isTactic) return 28;
            if (info.isFreeTreasure) return 5;
            return 10;
        }

        function botPlayPhase(turnNumber) {
            var actions = [];
            var maxActions = 4;
            while (maxActions-- > 0) {
                var hand = store.cardsInZone('p2', Z.HAND);
                var wealth = readyTreasures('p2').length;
                var playable = hand.filter(function (c) {
                    var info = cardInfo(c.libId);
                    if (info.isCommander || info.isFreeTreasure) return false;
                    if (info.cost > wealth) return false;
                    if (info.isEquipment && !findBotAttachmentHost(true)) return false;
                    if (info.isEnchantment && !findBotAttachmentHost(false)) return false;
                    return true;
                });
                if (!playable.length) break;

                playable.sort(function (a, b) {
                    return playPriority(cardInfo(b.libId), wealth) - playPriority(cardInfo(a.libId), wealth);
                });

                var pick = playable[0];
                var info = cardInfo(pick.libId);
                if (!spendTreasure('p2', info.cost)) break;

                if (info.isSpell) {
                    actions.push(resolveBotSpell(pick, info));
                } else if (info.isEquipment || info.isEnchantment) {
                    var host = findBotAttachmentHost(info.isEquipment);
                    if (!host) break;
                    var ax = Math.min(0.86, (host.x || 0.1) + 0.03);
                    var ay = Math.min(0.82, (host.y || 0.14) + 0.08);
                    store.moveCard(pick.id, { zone: Z.FIELD, x: ax, y: ay });
                    combat.attach(pick.id, host.id);
                    combat.markEntered(pick.id, turnNumber);
                    actions.push('equipped ' + info.name + ' to ' + cardInfo(host.libId).name);
                } else if (info.isTactic) {
                    store.cardsInZone('p2', Z.FIELD).forEach(function (existing) {
                        if (cardInfo(existing.libId).isTactic) {
                            store.moveCard(existing.id, { zone: Z.DISCARD, rot: 0 });
                        }
                    });
                    var tSlot = nextBotFieldSlot(true);
                    store.moveCard(pick.id, { zone: Z.FIELD, x: tSlot.x, y: tSlot.y });
                    combat.markEntered(pick.id, turnNumber);
                    actions.push('played Tactic ' + info.name);
                } else if (info.isHolding) {
                    var hSlot = nextBotFieldSlot(true);
                    store.moveCard(pick.id, { zone: Z.FIELD, x: hSlot.x, y: hSlot.y });
                    combat.markEntered(pick.id, turnNumber);
                    actions.push('played Holding ' + info.name);
                } else if (info.isQuest) {
                    var qSlot = nextBotFieldSlot(true);
                    store.moveCard(pick.id, {
                        zone: Z.FIELD,
                        x: qSlot.x,
                        y: qSlot.y,
                        rot: combat.questEnterRotation()
                    });
                    combat.markEntered(pick.id, turnNumber);
                    actions.push('played Quest ' + info.name);
                } else if (info.isFreeTreasure || info.isWealth) {
                    /* Other Wealth cards are not free-Treasure; leave them for banking/effects. */
                    store.moveCard(pick.id, { zone: Z.FIELD, x: 0.7, y: 0.55 });
                    combat.markEntered(pick.id, turnNumber);
                    actions.push('played Wealth ' + info.name);
                } else {
                    /* Unit or Hero */
                    var uSlot = null;
                    var enemies = enemyTargets().filter(function (t) {
                        return cardInfo(t.libId).canAssaultType;
                    });
                    var wantGarrison = info.isUnit && enemies.length > 2 && readyTreasures('p2').length >= 1;
                    if (wantGarrison || (info.isUnit && readyTreasures('p2').length >= 1 && Math.random() < 0.3)) {
                        var holdSlot = findBotHoldingSlotForUnit();
                        if (holdSlot && spendTreasure('p2', 1)) uSlot = holdSlot;
                    }
                    if (!uSlot) uSlot = nextBotFieldSlot(false);
                    store.moveCard(pick.id, { zone: Z.FIELD, x: uSlot.x, y: uSlot.y, rot: 0 });
                    combat.markEntered(pick.id, turnNumber);
                    actions.push('played ' + info.name);
                }
            }
            if (actions.length) {
                if (sfx && sfx.place) sfx.place();
                onStatus('Bot ' + actions.join(' · '));
            }
        }

        function botCombatPhase() {
            var attackers = store.cardsInZone('p2', Z.FIELD).filter(function (c) {
                return combat.canAssault({ boardId: 'p2', card: c }, { asBot: true });
            });
            if (!attackers.length) return;

            /* Hit with highest attack first so kill shots land before chump trades. */
            attackers.sort(function (a, b) {
                return effectiveStats('p2', b).atk - effectiveStats('p2', a).atk;
            });

            var log = [];
            var alreadyTargeted = Object.create(null);

            attackers.forEach(function (att) {
                if (store.isMatchOver && store.isMatchOver()) return;
                var attLive = store.findCard(att.id);
                if (!attLive || !combat.canAssault(attLive, { asBot: true })) return;

                var targets = combat.validAssaultTargets('p2');
                if (!targets.length) return;

                var scored = targets.map(function (t) {
                    var s = combat.scoreAssault('p2', attLive.card, t.card);
                    var score = s.score;
                    if (alreadyTargeted[t.card.id]) score -= 8;
                    if (s.tStats.dmg > 0) score += 6;
                    return { target: t.card, score: score };
                });
                scored.sort(function (a, b) { return b.score - a.score; });
                var best = scored[0];
                if (!best || best.score < 5) return;

                alreadyTargeted[best.target.id] = true;
                var result = combat.assault(att.id, best.target.id, { asBot: true });
                if (result && result.ok) log.push(result.log);
            });

            if (log.length) {
                onStatus('Combat: ' + log.join(' · '));
            }
        }

        function runBotTurn(turnNumber) {
            if (!active) return;
            clearTimers();

            later(function () {
                if (!active) return;
                var skipFn = function (c) { return combat.shouldSkipUntap(c); };
                store.untapAll('p2', skipFn);
                combat.advanceQuests('p2');
                combat.clearDamageForTurn('p2');
                var drawN = turnNumber === 1 ? 1 : 2;
                var drawn = store.drawToHand('p2', drawN);
                if (drawn.length && sfx && sfx.draw) sfx.draw();
                onStatus('Bot Turn #' + turnNumber + ' · untapped & drew ' + drawn.length);
            }, 600);

            later(function () {
                if (!active) return;
                botTreasuryPhase();
                /* Optional: spend 4 Wealth to dig when hand is weak. */
                if (readyTreasures('p2').length >= 6 && store.cardsInZone('p2', Z.HAND).length <= 3) {
                    combat.spendWealthToDraw('p2', 1);
                }
            }, 1350);

            later(function () {
                if (!active) return;
                botPlayPhase(turnNumber);
            }, 2200);

            later(function () {
                if (!active) return;
                botCombatPhase();
            }, 3100);

            later(function () {
                if (!active) return;
                var st = store.getState();
                var cur = st.turn || {};
                if (cur.phase === 'ended') return;
                if (cur.phase !== 'play' || cur.activeSeat !== 2) return;
                combat.clearDamageForTurn('p1');
                store.applyTurnState({
                    phase: 'announce',
                    activeSeat: 1,
                    turnNumber: (cur.turnNumber || 1) + 1,
                    coin: cur.coin,
                    coinNonce: cur.coinNonce || 0,
                    announceNonce: (cur.announceNonce || 0) + 1,
                    winnerSeat: null,
                    winReason: ''
                });
            }, 3950);
        }

        function start() {
            var p2Built = buildRandom60 ? buildRandom60() : null;
            var p2Ids = p2Built && p2Built.ids ? p2Built.ids : [];
            if (!p2Ids.length) {
                onStatus('Library is still loading — try Play vs Bot again in a moment');
                return false;
            }

            clearTimers();
            lastBotTurnKey = '';
            if (combat && combat.reset) combat.reset();
            store.setLocalSeat(1);
            store.setRoomBothSeated(true);

            var p1NonCmd = store.cardList('p1').filter(function (c) { return !c.isCommander; });
            if (store.getDeckIds('p1').length === 0 && p1NonCmd.length === 0) {
                var p1Built = buildRandom60();
                if (p1Built && p1Built.ids && p1Built.ids.length) {
                    store.setDeck('p1', p1Built.ids);
                }
            }
            if (store.cardsInZone('p1', Z.HAND).length === 0 && store.getDeckIds('p1').length > 0) {
                store.drawToHand('p1', 7);
            }
            var p1Cmd = store.getSeatCommanderId ? store.getSeatCommanderId('p1') : '';
            if (!p1Cmd && typeof opts.pickRandomCommander === 'function') {
                p1Cmd = opts.pickRandomCommander('');
                if (p1Cmd && store.setSeatCommander) store.setSeatCommander('p1', p1Cmd);
            }

            store.clearBoard('p2');
            if (typeof opts.pickRandomCommander === 'function' && store.setSeatCommander) {
                var p2Cmd = opts.pickRandomCommander(p1Cmd);
                if (p2Cmd) store.setSeatCommander('p2', p2Cmd);
            }
            store.setDeck('p2', p2Ids);
            store.drawToHand('p2', 7);

            active = true;
            var coin = Math.random() < 0.5 ? 'heads' : 'tails';
            store.startCoinFlip(coin);
            onStatus('Bot match started · flipping coin…');
            onModeChange(true);
            return true;
        }

        function stop() {
            if (!active) return;
            active = false;
            lastBotTurnKey = '';
            clearTimers();
            store.clearBoard('p2');
            store.setLocalSeat(null);
            onStatus('Bot match ended');
            onModeChange(false);
        }

        store.subscribe(function (st, change) {
            if (!active) return;
            if (!st.localSeat) {
                active = false;
                clearTimers();
                onModeChange(false);
                return;
            }
            var turn = st.turn || {};
            if (turn.phase === 'ended') {
                clearTimers();
                onStatus(turn.winnerSeat === 1
                    ? 'You win — Bot Commander defeated'
                    : 'Bot wins — your Commander defeated');
                return;
            }
            if (change && change.type === 'turn' && turn.phase === 'play' && turn.activeSeat === 2) {
                var key = 'bot:' + (turn.turnNumber || 1);
                if (lastBotTurnKey !== key) {
                    lastBotTurnKey = key;
                    runBotTurn(turn.turnNumber || 1);
                }
            }
        });

        return {
            start: start,
            stop: stop,
            isActive: isActive
        };
    }

    global.CardPlayerBot = { create: createBot };
})(typeof window !== 'undefined' ? window : globalThis);
