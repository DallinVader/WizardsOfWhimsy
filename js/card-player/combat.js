/**
 * Card Player — shared Wizards of Whimsy combat / card-rules helpers.
 * Used by both the human player and the AI bot so Assault, Protect, damage,
 * Quests, Treasure, and summoning sickness stay consistent.
 */
(function (global) {
    'use strict';

    function parseNum(val, fallback) {
        if (val == null || val === '') return fallback;
        var m = String(val).match(/-?\d+/);
        return m ? parseInt(m[0], 10) : fallback;
    }

    function createCombat(opts) {
        var store = opts.store;
        var library = opts.library;
        var sfx = opts.sfx;
        var onStatus = opts.onStatus || function () {};
        var Z = store.ZONES;

        var enteredTurn = Object.create(null); /* cardId -> turnNumber when it entered play */
        var attachedTo = Object.create(null);  /* attachCardId -> hostCardId */
        var damageOn = Object.create(null);    /* cardId -> accumulated damage */
        var listeners = [];

        function emit() {
            listeners.forEach(function (fn) {
                try { fn(); } catch (e) { /* ignore */ }
            });
        }

        function subscribe(fn) {
            listeners.push(fn);
            return function () {
                listeners = listeners.filter(function (f) { return f !== fn; });
            };
        }

        function isExhausted(card) {
            /* 90° and 270° both read as Exhausted; 0° is upright. */
            var rot = ((card.rot || 0) % 360 + 360) % 360;
            return rot === 90 || rot === 270;
        }

        function cardInfo(libId) {
            var c = library && library.getById ? library.getById(libId) : null;
            var f = (c && c.state && c.state.fields) || {};
            var typeRaw = String((c && c.type) || f.Type || f.CardType || '').trim();
            var subtypeRaw = String((c && c.subtype) || f.Subtype || '').trim();
            var typeLow = typeRaw.toLowerCase();
            var subLow = subtypeRaw.toLowerCase();
            var text = (library && library.cardRulesText) ? library.cardRulesText(libId) : String((c && c.rulesText) || '');
            var cost = Math.max(0, parseNum(
                (c && c.treasureCost != null && c.treasureCost !== '') ? c.treasureCost : f.TreasureCost,
                2
            ));

            var isEquipment = /equipment/.test(typeLow);
            var isEnchantment = /enchantment/.test(typeLow) || (/spell/.test(typeLow) && /enchantment/.test(subLow));
            var isHolding = /holding/.test(typeLow);
            var isCommander = /commander/.test(typeLow);
            var isTactic = /tactic/.test(typeLow);
            var isQuest = /quest/.test(typeLow);
            var isWealth = /wealth/.test(typeLow);
            var isSpell = (/spell|order/.test(typeLow)) && !isEnchantment;
            var isHero = typeLow === 'hero';
            /* Units and Heroes share Assault/Protect rules but are distinct types for card effects. */
            var isUnit = typeLow === 'unit' ||
                (/creature|ally|minion/.test(typeLow) && !isHero && !isCommander && !isHolding && !isEquipment);

            var rawAtk = (c && c.attack !== '' && c.attack != null) ? c.attack : f.DamageID;
            var rawDef = (c && c.defense !== '' && c.defense != null) ? c.defense : f.DefenseID;
            var canFight = isUnit || isHero;
            var baseAtk = parseNum(rawAtk, canFight ? Math.max(1, Math.ceil(cost * 0.6)) : (isCommander ? 2 : 0));
            var baseDef = parseNum(
                rawDef,
                isCommander ? 20
                    : isHolding ? Math.max(3, cost + 2)
                    : canFight ? Math.max(1, cost)
                    : 0
            );

            var atkBonus = 0;
            var defBonus = 0;
            if (isEquipment || isEnchantment) {
                var mAtk = text.match(/\+(\d+)\s*(attack|damage)/i);
                var mDef = text.match(/\+(\d+)\s*defense/i);
                atkBonus = mAtk ? parseInt(mAtk[1], 10) : (isEquipment ? 1 : 0);
                defBonus = mDef ? parseInt(mDef[1], 10) : (isEquipment ? 1 : 0);
            }

            var name = (library && library.displayName) ? library.displayName(libId) : libId;
            /* Named Wealth card "Treasure" skips the discard-to-bank cost. */
            var isFreeTreasure = isWealth && /^treasure$/i.test(String(name).trim());

            return {
                name: name,
                type: typeRaw,
                subtype: subtypeRaw,
                text: text,
                cost: cost,
                isEquipment: isEquipment,
                isEnchantment: isEnchantment,
                isHolding: isHolding,
                isCommander: isCommander,
                isTactic: isTactic,
                isSpell: isSpell,
                isUnit: isUnit,
                isHero: isHero,
                isQuest: isQuest,
                isWealth: isWealth,
                isFreeTreasure: isFreeTreasure,
                canAssaultType: canFight,
                baseAtk: baseAtk,
                baseDef: baseDef,
                atkBonus: atkBonus,
                defBonus: defBonus
            };
        }

        function effectiveStats(boardId, card) {
            var info = cardInfo(card.libId);
            var atk = info.baseAtk;
            var def = info.baseDef;
            store.cardsInZone(boardId, Z.FIELD).forEach(function (other) {
                if (other.id === card.id) return;
                if (attachedTo[other.id] === card.id) {
                    var oi = cardInfo(other.libId);
                    atk += oi.atkBonus;
                    def += oi.defBonus;
                }
            });
            /*
             * Exhausted Units/Heroes have half Defense (rounded up).
             * Example: 3 Defense → 2 while Exhausted.
             */
            var maxDef = Math.max(0, def);
            if (isExhausted(card) && (info.isUnit || info.isHero)) {
                maxDef = Math.ceil(maxDef / 2);
            }
            var dmg = damageOn[card.id] || 0;
            return {
                atk: Math.max(0, atk),
                maxDef: maxDef,
                remDef: Math.max(0, maxDef - dmg),
                printedDef: Math.max(0, def),
                dmg: dmg,
                info: info
            };
        }

        function currentTurnNumber() {
            var t = store.getState().turn || {};
            return t.turnNumber || 1;
        }

        function markEntered(cardId, turnNumber) {
            var turn = turnNumber != null ? turnNumber : currentTurnNumber();
            var found = store.findCard(cardId);
            /* e.g. Peasents: "This Unit starts Unexhausted." — may Assault the turn it enters. */
            if (found && /starts\s+unexhausted/i.test(cardInfo(found.card.libId).text)) {
                enteredTurn[cardId] = turn - 1;
                return;
            }
            enteredTurn[cardId] = turn;
        }

        function attach(attachId, hostId) {
            attachedTo[attachId] = hostId;
            emit();
        }

        function getAttachHost(attachId) {
            return attachedTo[attachId] || null;
        }

        function getDamage(cardId) {
            return damageOn[cardId] || 0;
        }

        function applyDamage(cardId, amount) {
            if (!amount) return;
            damageOn[cardId] = (damageOn[cardId] || 0) + amount;
            emit();
            checkCommanderDefeat();
        }

        function discardWithAttachments(boardId, cardId) {
            store.moveCard(cardId, { zone: Z.DISCARD, rot: 0 });
            delete damageOn[cardId];
            delete enteredTurn[cardId];
            Object.keys(attachedTo).forEach(function (attId) {
                if (attachedTo[attId] !== cardId) return;
                delete attachedTo[attId];
                var found = store.findCard(attId);
                if (found && found.boardId === boardId && found.card.zone === Z.FIELD) {
                    store.moveCard(attId, { zone: Z.DISCARD, rot: 0 });
                }
            });
            emit();
        }

        /** Damage on your cards resets at the start of your turn. */
        function clearDamageForTurn(boardId) {
            store.cardsInZone(boardId, Z.COMMANDER).forEach(function (c) {
                delete damageOn[c.id];
            });
            store.cardsInZone(boardId, Z.FIELD).forEach(function (c) {
                delete damageOn[c.id];
            });
            emit();
        }

        function healCommanders(boardId) {
            clearDamageForTurn(boardId);
        }

        function canAssault(found, options) {
            options = options || {};
            if (!found || !found.card) return false;
            if (!options.asBot && !store.canEdit(found.boardId)) return false;
            if (found.card.zone !== Z.FIELD && found.card.zone !== Z.COMMANDER) return false;
            if (isExhausted(found.card)) return false;
            var turn = currentTurnNumber();
            if ((enteredTurn[found.card.id] || 0) >= turn) return false;
            var st = effectiveStats(found.boardId, found.card);
            return st.info.canAssaultType && st.atk > 0;
        }

        function canProtect(found) {
            if (!found || !found.card) return false;
            if (found.card.zone !== Z.FIELD) return false;
            if (isExhausted(found.card)) return false;
            var st = effectiveStats(found.boardId, found.card);
            return st.info.canAssaultType && (st.atk > 0 || st.printedDef > 0);
        }

        function enemyBoardId(myBoardId) {
            return myBoardId === 'p2' ? 'p1' : 'p2';
        }

        function validAssaultTargets(attackerBoardId) {
            var enemy = enemyBoardId(attackerBoardId);
            var list = [];
            function pushIfValid(c) {
                var info = cardInfo(c.libId);
                if (info.isEquipment || info.isEnchantment || info.isTactic || info.isSpell || info.isQuest) return;
                if (info.isUnit || info.isHero || info.isHolding || info.isCommander || info.baseDef > 0) {
                    list.push({ boardId: enemy, card: c });
                }
            }
            store.cardsInZone(enemy, Z.FIELD).forEach(pushIfValid);
            store.cardsInZone(enemy, Z.COMMANDER).forEach(pushIfValid);
            return list;
        }

        function validProtectors(defenderBoardId, targetId) {
            return store.cardsInZone(defenderBoardId, Z.FIELD).filter(function (c) {
                if (c.id === targetId) return false;
                return canProtect({ boardId: defenderBoardId, card: c });
            });
        }

        function pickBestProtector(defenderBoardId, targetId, incomingAtk) {
            var target = store.findCard(targetId);
            if (!target || target.boardId !== defenderBoardId) return null;
            var tStats = effectiveStats(defenderBoardId, target.card);
            var wouldKill = tStats.maxDef > 0 && incomingAtk >= tStats.remDef;
            var value = (tStats.info.isCommander ? 100 : 0) +
                (tStats.info.isHolding ? 40 : 0) +
                (tStats.info.canAssaultType ? 20 + tStats.atk * 2 + tStats.remDef : 0);
            if (!wouldKill && value < 50) return null;

            var protectors = validProtectors(defenderBoardId, targetId);
            if (!protectors.length) return null;

            var scored = protectors.map(function (p) {
                var ps = effectiveStats(defenderBoardId, p);
                var dies = ps.maxDef > 0 && incomingAtk >= ps.remDef;
                var score = 0;
                if (wouldKill && !dies) score += 80;
                else if (wouldKill) score += 40;
                else if (!dies) score += 20;
                else score -= 30;
                score += Math.max(0, 12 - ps.atk - ps.remDef);
                if (tStats.info.isCommander) score += 50;
                return { id: p.id, score: score };
            });
            scored.sort(function (a, b) { return b.score - a.score; });
            return scored[0] && scored[0].score > 0 ? scored[0].id : null;
        }

        function assault(attackerId, targetId, options) {
            options = options || {};
            var attFound = store.findCard(attackerId);
            var tgtFound = store.findCard(targetId);
            if (!attFound || !tgtFound) return { ok: false, reason: 'missing' };
            if (!canAssault(attFound, { asBot: !!options.asBot })) return { ok: false, reason: 'cannot-assault' };

            var enemy = enemyBoardId(attFound.boardId);
            if (tgtFound.boardId !== enemy) return { ok: false, reason: 'not-enemy' };

            var valid = validAssaultTargets(attFound.boardId);
            var isValid = valid.some(function (t) { return t.card.id === targetId; });
            if (!isValid) return { ok: false, reason: 'invalid-target' };

            var aStats = effectiveStats(attFound.boardId, attFound.card);
            var tStats = effectiveStats(tgtFound.boardId, tgtFound.card);

            var protectorId = options.protectorId || null;
            if (!protectorId && options.autoProtect) {
                protectorId = pickBestProtector(tgtFound.boardId, targetId, aStats.atk);
            }

            var defFound = tgtFound;
            var defStats = tStats;
            var protectedWith = null;
            if (protectorId) {
                var prot = store.findCard(protectorId);
                if (prot && prot.boardId === tgtFound.boardId && canProtect(prot)) {
                    defFound = prot;
                    defStats = effectiveStats(prot.boardId, prot.card);
                    protectedWith = defStats.info.name;
                } else {
                    protectorId = null;
                }
            }

            /* Counter-damage uses the defender's Attack (full — Exhausted halves Defense, not Attack). */
            var defCounter = defStats.atk;
            var damageId = defFound.card.id;

            damageOn[damageId] = (damageOn[damageId] || 0) + aStats.atk;
            var targetDestroyed = defStats.maxDef > 0 && damageOn[damageId] >= defStats.maxDef;

            if (defCounter > 0) {
                damageOn[attackerId] = (damageOn[attackerId] || 0) + defCounter;
            }
            var aAfter = effectiveStats(attFound.boardId, attFound.card);
            var attackerDestroyed = aAfter.maxDef > 0 && (damageOn[attackerId] || 0) >= aAfter.maxDef;

            var log = aStats.info.name + ' assaulted ' + tStats.info.name + ' for ' + aStats.atk;
            if (protectedWith) {
                log = aStats.info.name + ' assaulted ' + tStats.info.name +
                    ' · ' + protectedWith + ' Protected (' + aStats.atk + ' dmg)';
            }

            var commanderFallenBoard = null;
            if (targetDestroyed) {
                if (defStats.info.isCommander) {
                    log += ' · Commander defeated!';
                    commanderFallenBoard = defFound.boardId;
                } else {
                    discardWithAttachments(defFound.boardId, damageId);
                    if (sfx && sfx.discard) sfx.discard();
                    log += ' · destroyed ' + defStats.info.name;
                }
            } else if (protectorId) {
                store.moveCard(protectorId, { rot: 90 });
            }

            if (attackerDestroyed) {
                discardWithAttachments(attFound.boardId, attackerId);
                if (sfx && sfx.discard) sfx.discard();
                log += ' · ' + aStats.info.name + ' was destroyed';
            } else {
                store.moveCard(attackerId, { rot: 90 });
                if (sfx && sfx.place) sfx.place();
            }

            emit();
            onStatus(log);
            var win = null;
            if (commanderFallenBoard) {
                win = declareWinnerFromLoserBoard(commanderFallenBoard);
            }
            return {
                ok: true,
                log: log,
                targetDestroyed: targetDestroyed,
                attackerDestroyed: attackerDestroyed,
                damageDealt: aStats.atk,
                counterDamage: defCounter,
                protectedWith: protectedWith,
                winnerSeat: win && win.winnerSeat,
                matchOver: !!(win && win.winnerSeat)
            };
        }

        function commanderCards(boardId) {
            var list = [];
            store.cardsInZone(boardId, Z.COMMANDER).forEach(function (c) { list.push(c); });
            store.cardsInZone(boardId, Z.FIELD).forEach(function (c) {
                if (cardInfo(c.libId).isCommander || c.isCommander) list.push(c);
            });
            return list;
        }

        function isCommanderLethal(boardId, card) {
            var st = effectiveStats(boardId, card);
            return st.maxDef > 0 && (damageOn[card.id] || 0) >= st.maxDef;
        }

        /**
         * If a Commander's Defense is at 0, the opposing player wins.
         */
        function declareWinnerFromLoserBoard(loserBoardId) {
            if (store.isMatchOver && store.isMatchOver()) {
                return store.getState().turn;
            }
            var winnerSeat = loserBoardId === 'p2' ? 1 : 2;
            var loserName = loserBoardId === 'p2' ? 'Player 2' : 'Player 1';
            var turn = store.endMatch
                ? store.endMatch(winnerSeat, 'commander')
                : null;
            onStatus(loserName + '\'s Commander fell · Player ' + winnerSeat + ' wins!');
            return turn || { winnerSeat: winnerSeat };
        }

        function checkCommanderDefeat() {
            if (store.isMatchOver && store.isMatchOver()) return null;
            var boards = ['p1', 'p2'];
            var i;
            for (i = 0; i < boards.length; i++) {
                var boardId = boards[i];
                var cmds = commanderCards(boardId);
                var j;
                for (j = 0; j < cmds.length; j++) {
                    if (isCommanderLethal(boardId, cmds[j])) {
                        return declareWinnerFromLoserBoard(boardId);
                    }
                }
            }
            return null;
        }

        function scoreAssault(attackerBoardId, attCard, tgtCard) {
            var aStats = effectiveStats(attackerBoardId, attCard);
            var enemy = enemyBoardId(attackerBoardId);
            var tStats = effectiveStats(enemy, tgtCard);
            var defCounter = tStats.atk;
            var killsTarget = tStats.maxDef > 0 && aStats.atk >= tStats.remDef;
            var survives = defCounter < aStats.remDef;
            var score = 0;
            if (killsTarget && survives) score += 100;
            else if (killsTarget) score += 55;
            else if (survives) score += 28;
            else score -= 15;
            if (tStats.info.isCommander) score += killsTarget ? 80 : 35;
            if (tStats.info.isHolding) score += 18;
            if (tStats.info.canAssaultType) score += tStats.atk * 4 + (killsTarget ? 10 : 0);
            if (!killsTarget && tStats.remDef > 0 && aStats.atk / tStats.remDef > 0.5) score += 12;
            return { score: score, defCounter: defCounter, aStats: aStats, tStats: tStats };
        }

        /**
         * Quests enter Exhausted at 270° and advance 90° toward upright each of your turns.
         * Ability applies only when upright (rot === 0).
         */
        function questEnterRotation() {
            return 270;
        }

        function shouldSkipUntap(card) {
            var info = cardInfo(card.libId);
            if (info.isQuest) return true;
            if (library && typeof library.skipsStartOfTurnUntap === 'function') {
                return library.skipsStartOfTurnUntap(card.libId);
            }
            return false;
        }

        function advanceQuests(boardId) {
            var changed = 0;
            store.cardsInZone(boardId, Z.FIELD).forEach(function (c) {
                if (!cardInfo(c.libId).isQuest) return;
                var rot = ((c.rot || 0) % 360 + 360) % 360;
                if (rot === 0) return;
                var next = rot - 90;
                if (next < 0) next = 0;
                store.moveCard(c.id, { rot: next });
                changed += 1;
            });
            return changed;
        }

        function isQuestUpright(card) {
            return ((card.rot || 0) % 360) === 0 && cardInfo(card.libId).isQuest;
        }

        /** Ready Wealth: each upright Quest for Fortune doubles Treasure value. */
        function treasureWealth(boardId) {
            var ready = store.cardsInZone(boardId, Z.TREASURE).filter(function (c) {
                return !isExhausted(c);
            }).length;
            var mult = 1;
            store.cardsInZone(boardId, Z.FIELD).forEach(function (c) {
                if (!isQuestUpright(c)) return;
                if (/quest for fortune/i.test(cardInfo(c.libId).name)) mult = Math.max(mult, 2);
            });
            return ready * mult;
        }

        function spendTreasure(boardId, amount) {
            var ready = store.cardsInZone(boardId, Z.TREASURE).filter(function (c) {
                return !isExhausted(c);
            });
            if (ready.length < amount) return false;
            var i;
            for (i = 0; i < amount; i++) {
                store.moveCard(ready[i].id, { rot: 90 });
            }
            return true;
        }

        function spendWealthToDraw(boardId, drawCount) {
            drawCount = drawCount == null ? 1 : drawCount;
            if (!spendTreasure(boardId, 4)) return { ok: false, reason: 'need-4-wealth' };
            var drawn = store.drawToHand(boardId, drawCount);
            if (drawn.length && sfx && sfx.draw) sfx.draw();
            onStatus('Spent 4 Wealth · drew ' + drawn.length);
            return { ok: true, drawn: drawn.length };
        }

        function bankFreeTreasure(cardId) {
            var found = store.findCard(cardId);
            if (!found) return { ok: false };
            var info = cardInfo(found.card.libId);
            if (!info.isFreeTreasure) return { ok: false, reason: 'not-free' };
            /* Named Treasure: play face-up to Treasury Exhausted. */
            store.moveCard(cardId, { zone: Z.TREASURE, rot: 90, faceDown: false });
            if (sfx && sfx.place) sfx.place();
            onStatus('Banked Treasure card (exhausted)');
            return { ok: true };
        }

        function reset() {
            enteredTurn = Object.create(null);
            attachedTo = Object.create(null);
            damageOn = Object.create(null);
            emit();
        }

        return {
            parseNum: parseNum,
            cardInfo: cardInfo,
            effectiveStats: effectiveStats,
            isExhausted: isExhausted,
            canAssault: canAssault,
            canProtect: canProtect,
            validAssaultTargets: validAssaultTargets,
            validProtectors: validProtectors,
            pickBestProtector: pickBestProtector,
            assault: assault,
            scoreAssault: scoreAssault,
            checkCommanderDefeat: checkCommanderDefeat,
            declareWinnerFromLoserBoard: declareWinnerFromLoserBoard,
            markEntered: markEntered,
            attach: attach,
            getAttachHost: getAttachHost,
            getDamage: getDamage,
            applyDamage: applyDamage,
            discardWithAttachments: discardWithAttachments,
            healCommanders: healCommanders,
            clearDamageForTurn: clearDamageForTurn,
            enemyBoardId: enemyBoardId,
            currentTurnNumber: currentTurnNumber,
            questEnterRotation: questEnterRotation,
            shouldSkipUntap: shouldSkipUntap,
            advanceQuests: advanceQuests,
            isQuestUpright: isQuestUpright,
            treasureWealth: treasureWealth,
            spendTreasure: spendTreasure,
            spendWealthToDraw: spendWealthToDraw,
            bankFreeTreasure: bankFreeTreasure,
            subscribe: subscribe,
            reset: reset
        };
    }

    global.CardPlayerCombat = { create: createCombat };
})(typeof window !== 'undefined' ? window : globalThis);
