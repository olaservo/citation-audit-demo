// Citation prefixes. Each scope that gives out prefixes, such as a host or a
// gateway connection, holds a random 32-byte key and a counter. The prefix of
// its i-th tool call is a keyed permutation of i, written as four characters
// of [a-z0-9]. So the first 36^4 tool calls in a scope get distinct prefixes,
// no one without the key can tell which prefix comes next, and the state is
// one key and one number however many calls there are.
import { createHash, createHmac, randomBytes } from 'node:crypto';

import { PREFIX_ALPHABET, PREFIX_LENGTH } from './citation-namespace.ts';

/** 36^4 = 1,679,616 prefixes in a scope. */
export const PREFIX_SPACE = PREFIX_ALPHABET.length ** PREFIX_LENGTH;
export const KEY_BYTES = 32;

// A balanced Feistel network on 22 bits, the smallest even width that holds
// PREFIX_SPACE, with HMAC-SHA256 as the round function. Ten rounds, as in
// NIST's FF1 for small domains. Cycle-walking maps it onto [0, PREFIX_SPACE):
// a value past the end is encrypted again until it lands inside, which keeps
// it a permutation, in about 2.5 steps on average.
const HALF_BITS = 11;
const HALF = 1 << HALF_BITS;
const ROUNDS = 10;

/** A fresh random key from node:crypto. */
export function newPrefixKey(): Uint8Array {
    return randomBytes(KEY_BYTES);
}

/** A key derived from a seed with SHA-256, so seeded runs give the same prefixes. Not for production. */
export function keyFromSeed(seed: string): Uint8Array {
    return createHash('sha256').update(seed).digest();
}

/** `n` in [0, PREFIX_SPACE) as PREFIX_LENGTH digits of PREFIX_ALPHABET, padded with its zero digit `a`. */
export function encodePrefix(n: number): string {
    let prefix = '';
    for (let i = 0; i < PREFIX_LENGTH; i++) {
        prefix = PREFIX_ALPHABET[n % PREFIX_ALPHABET.length] + prefix;
        n = Math.floor(n / PREFIX_ALPHABET.length);
    }
    return prefix;
}

/** Throws a RangeError unless `index` is a counter value in [0, PREFIX_SPACE). */
export function checkIndex(index: unknown): asserts index is number {
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
        throw new RangeError(`a citation prefix index is a whole number, not ${String(index)}`);
    }
    if (index >= PREFIX_SPACE) {
        throw new RangeError(`citation prefixes exhausted: all ${PREFIX_SPACE} in this scope are used. Start a new scope, with a new key`);
    }
}

/** A keyed pseudorandom permutation of [0, PREFIX_SPACE). */
export class PrefixPermutation {
    readonly #key: Buffer;
    /** Round outputs already computed: at most ROUNDS * HALF of them, whatever the index. -1 when not yet. */
    readonly #memo = new Int16Array(ROUNDS * HALF).fill(-1);

    constructor(key: Uint8Array) {
        if (key.length !== KEY_BYTES) throw new TypeError(`a citation prefix key is ${KEY_BYTES} bytes, not ${key.length}`);
        this.#key = Buffer.from(key);
    }

    #round(round: number, half: number): number {
        const at = round * HALF + half;
        let out = this.#memo[at]!;
        if (out < 0) {
            out = createHmac('sha256', this.#key).update(Buffer.from([round, half >> 8, half & 0xff])).digest().readUInt16BE(0) & (HALF - 1);
            this.#memo[at] = out;
        }
        return out;
    }

    #feistel(x: number): number {
        let left = x >>> HALF_BITS;
        let right = x & (HALF - 1);
        for (let round = 0; round < ROUNDS; round++) [left, right] = [right, left ^ this.#round(round, right)];
        return (left << HALF_BITS) | right;
    }

    /** The permuted value of `index`. Throws a RangeError for an index outside [0, PREFIX_SPACE). */
    at(index: number): number {
        checkIndex(index);
        let x = this.#feistel(index);
        while (x >= PREFIX_SPACE) x = this.#feistel(x);
        return x;
    }

    /** The prefix for counter value `index`. */
    prefixAt(index: number): string {
        return encodePrefix(this.at(index));
    }
}

/**
 * Gives one scope its prefixes, in counter order. Taking a prefix is
 * synchronous, so overlapping tool calls in one Node process never get the
 * same counter value.
 *
 * When all PREFIX_SPACE prefixes are used, `take` throws instead of starting
 * over with a new key: by then every prefix belongs to an earlier tool call,
 * so every later label would collide with one.
 */
export class PrefixAllocator {
    readonly #permutation: PrefixPermutation;
    #next: number;

    /** `key`: a fresh random one unless the demo, a test, or the CLI passes one. `next`: the first counter value to use. */
    constructor(key: Uint8Array = newPrefixKey(), next = 0) {
        this.#permutation = new PrefixPermutation(key);
        this.#next = next;
    }

    /** How many prefixes this scope has given out, and the next counter value. */
    get issued(): number {
        return this.#next;
    }

    take(): string {
        const prefix = this.#permutation.prefixAt(this.#next);
        this.#next++;
        return prefix;
    }
}
