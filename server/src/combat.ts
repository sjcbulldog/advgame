import { abilityModifier, validAbilities, type Abilities } from '@adv/protocol';

export type AttackAbility = 'strength' | 'dexterity';

export interface Weapon {
  dice: number;
  sides: number;
  ability: AttackAbility;
  reach: number;
  cooldownMs: number;
}

export interface CombatEntity {
  mob: boolean;
  abilities: Abilities;
  maxHealth: number;
  attack: Weapon;
  speed: number;
  detectionRange: number;
  respawnMs: number;
  xp: number;
  gold: number;
}

export const FISTS: Weapon = { dice: 1, sides: 2, ability: 'strength', reach: 2.5, cooldownMs: 1000 };

export class CombatRecovery {
  private readonly next = new Map<string, number>();

  connected(userId: string, now: number): void {
    if (!this.next.has(userId)) this.next.set(userId, now + 10000);
  }

  damaged(userId: string, now: number): void {
    this.next.set(userId, now + 10000);
  }

  disconnected(userId: string): void { this.next.delete(userId); }

  due(userId: string, now: number): boolean {
    const next = this.next.get(userId);
    if (next === undefined || now < next) return false;
    this.next.set(userId, now + 5000);
    return true;
  }
}

function integer(value: unknown, min: number, max: number): value is number {
  return Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
}

function finite(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}

export function parseWeapon(value: unknown): Weapon {
  const weapon = value as Weapon | null;
  if (!weapon || typeof weapon !== 'object' ||
      !integer(weapon.dice, 1, 16) || !integer(weapon.sides, 2, 100) ||
      (weapon.ability !== 'strength' && weapon.ability !== 'dexterity') ||
      !finite(weapon.reach, 0.1, 10) || !integer(weapon.cooldownMs, 100, 60000)) {
    throw new Error('Invalid combat weapon');
  }
  return { dice: weapon.dice, sides: weapon.sides, ability: weapon.ability, reach: weapon.reach, cooldownMs: weapon.cooldownMs };
}

export function parseCombatEntity(mob: unknown, value: unknown): CombatEntity {
  const entity = value as Omit<CombatEntity, 'mob'> | null;
  if (typeof mob !== 'boolean' || !entity || typeof entity !== 'object' ||
      !validAbilities(entity.abilities) || !integer(entity.maxHealth, 1, 65535) ||
      !finite(entity.speed, 0, 20) || !finite(entity.detectionRange, 0, 64) ||
      !integer(entity.respawnMs, 1000, 86400000) ||
      !integer(entity.xp, 0, 0xffffffff) || !integer(entity.gold, 0, 0xffffffff)) {
    throw new Error('Invalid combat entity');
  }
  return { mob, abilities: { ...entity.abilities }, maxHealth: entity.maxHealth,
    attack: parseWeapon(entity.attack), speed: entity.speed, detectionRange: entity.detectionRange,
    respawnMs: entity.respawnMs, xp: entity.xp, gold: entity.gold };
}

export interface AttackResult {
  roll: number;
  hit: boolean;
  critical: boolean;
  damage: number;
}

export function resolveAttack(attacker: Abilities, defender: Abilities, weapon: Weapon,
  level: number, random: () => number = Math.random): AttackResult {
  if (!validAbilities(attacker) || !validAbilities(defender) || !integer(level, 1, 65535)) {
    throw new Error('Invalid combatant');
  }
  const checked = parseWeapon(weapon);
  const die = (sides: number): number => {
    const sample = random();
    if (!finite(sample, 0, 1) || sample === 1) throw new Error('Invalid random sample');
    return 1 + Math.floor(sample * sides);
  };
  const roll = die(20);
  const critical = roll === 20;
  const hit = roll !== 1 && (critical || roll + abilityModifier(attacker[checked.ability]) +
    Math.floor((level - 1) / 2) >= 10 + abilityModifier(defender.dexterity));
  if (!hit) return { roll, hit, critical: false, damage: 0 };
  let damage = abilityModifier(attacker[checked.ability]);
  for (let n = 0; n < checked.dice * (critical ? 2 : 1); n++) damage += die(checked.sides);
  return { roll, hit, critical, damage: Math.max(1, damage) };
}

export function levelForXp(xp: number): number {
  if (!integer(xp, 0, 0xffffffff)) throw new Error('Invalid XP');
  return Math.floor((1 + Math.sqrt(1 + 4 * xp / 50)) / 2);
}

// Largest-remainder allocation; user ID breaks ties so totals remain deterministic.
export function splitXp(xp: number, contributions: ReadonlyMap<string, number>): Map<string, number> {
  if (!integer(xp, 0, 0xffffffff)) throw new Error('Invalid XP');
  const entries = [...contributions].map(([id, damage]) => {
    if (!id || !integer(damage, 1, 0xffffffff)) throw new Error('Invalid contribution');
    return { id, damage: BigInt(damage), amount: 0, remainder: 0n };
  });
  if (!entries.length) return new Map();
  const total = entries.reduce((sum, entry) => sum + entry.damage, 0n);
  for (const entry of entries) {
    const share = BigInt(xp) * entry.damage;
    entry.amount = Number(share / total);
    entry.remainder = share % total;
  }
  let left = xp - entries.reduce((sum, entry) => sum + entry.amount, 0);
  entries.sort((a, b) => a.remainder === b.remainder ? (a.id < b.id ? -1 : a.id > b.id ? 1 : 0) : a.remainder > b.remainder ? -1 : 1);
  for (const entry of entries) if (left > 0) { entry.amount++; left--; }
  return new Map(entries.map(({ id, amount }) => [id, amount]));
}
