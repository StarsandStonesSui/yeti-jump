/// The badge registry: who has minted what, which keys may say so, and the
/// stop switch (amendment 8 §8.8.4 and §8.8.5).
///
/// **This module holds everything the two badge modules share**, and the one
/// function that checks an eligibility note, so that `yeti_climber` and
/// `summit_yeti` cannot drift apart in what they check. Neither of them
/// contains a single check of its own.
///
/// **Nothing here is payable.** There is no `Coin` parameter anywhere in this
/// package, no price and no treasury. A player pays the network's gas for
/// their own transaction and nothing else.
module cosmic_jump_badges::registry;

use sui::clock::Clock;
use sui::ed25519;
use sui::event;
use sui::package;
use sui::table::{Self, Table};
use sui::vec_set::{Self, VecSet};

/// The eligibility note's domain separator. ASCII, no terminator, 25 bytes.
///
/// **Not one of the six identifiers fixed at launch**, and deliberately not
/// the record-signing label `sui-jump/signing/v1`, which is frozen and whose
/// message format is fixed: reusing that one would mean either two message
/// formats under one key - the shape a signature gets replayed from one
/// purpose into another - or a change to something that must not change.
///
/// Nothing is stored against this label, so a `v2` is available if the layout
/// ever has to change: a new label is a new accepted key in the set and an old
/// one retired. `packages/verifier/src/eligibility.ts` holds the same bytes
/// and a test on each side pins them.
const NOTE_LABEL: vector<u8> = b"cosmic-jump/yeti-badge/v1";

/// A raw Ed25519 public key, as `sui::ed25519` wants it.
const PUBLIC_KEY_BYTES: u64 = 32;

/// The Yeti Climber badge: ten verified Yeti Jump climbs.
const KIND_CLIMBER: u8 = 1;
/// The other one. Its name is in the module that defines its type.
const KIND_SUMMIT: u8 = 2;

/// This package version's number (Y3, the Move review's finding F1).
///
/// **Every earlier version of a Sui package stays callable after an upgrade.**
/// Without this, an upgrade that fixed a mint function would add a fixed one
/// beside the broken one, and anybody could go on calling the broken one
/// against the same registry. `claim` refuses any version but the registry's,
/// so a future upgrade can retire this one by moving the registry's number on
/// in a `migrate` of its own. Version 1 has nothing to migrate from.
const VERSION: u64 = 1;

/// The longest a note may live, from the chain's clock (Y3, finding F5).
///
/// The server signs notes for five minutes (§8.8.6). The contract allows ten,
/// for a clock that disagrees a little, and no more: a note that is good for a
/// year, from a server bug or a leaked key, is refused here.
const MAX_NOTE_LIFETIME_MS: u64 = 600_000;

/// One bit per badge type in the `minted` table's `u8`.
const BIT_CLIMBER: u8 = 1;
const BIT_SUMMIT: u8 = 2;

#[error]
const EPaused: vector<u8> = b"Minting is paused";
#[error]
const ENoteExpired: vector<u8> = b"This permission has expired. Ask for a new one and try again";
#[error]
const EBadNote: vector<u8> =
    b"This permission was not signed for this wallet, this badge and this package by a key the contract accepts";
#[error]
const EAlreadyMinted: vector<u8> = b"This wallet has already minted this badge";
#[error]
const EUnknownKind: vector<u8> = b"There is no such badge";
#[error]
const EKeyLength: vector<u8> = b"An Ed25519 public key is 32 bytes";
#[error]
const EKeyAlreadyAccepted: vector<u8> = b"That key is already accepted";
#[error]
const EUnknownKey: vector<u8> = b"That key is not accepted";
#[error]
const EWrongVersion: vector<u8> =
    b"This version of the badge contract has been retired. Use the current one";
#[error]
const ENoteTooLong: vector<u8> = b"This permission is valid for too long. Ask for a new one";

/// The one-time witness, so that `init` can claim the package's `Publisher`.
///
/// One `Publisher` serves the whole package - `Publisher` records the package,
/// not the module - so both badge modules create their Displays from this one.
public struct REGISTRY has drop {}

/// Permission to change the key set and to stop minting. Nothing else.
///
/// **The server never holds one.** It signs notes; it cannot add a key, cannot
/// remove one and cannot pause anything. On Testnet this goes to the throwaway
/// publisher key; at Y3 it is the owner's.
public struct AdminCap has key, store { id: UID }

/// Shared, and the only one there will ever be: `init` runs once and there is
/// no other constructor.
public struct BadgeRegistry has key {
    id: UID,
    /// **The note's domain separator: this registry's own object id.**
    ///
    /// Set once, in `init`, from the `UID` the registry is about to be built
    /// with, and never settable again - there is no function that changes it.
    ///
    /// It is a stored field rather than `object::id_address(registry)` read on
    /// the spot for one reason: a `#[test_only]` constructor can then set it
    /// to a fixed address, which is what makes the Move tests' signatures
    /// precomputable. A test cannot choose a `UID`.
    ///
    /// It is not `@cosmic_jump_badges`, the package's own named address, and
    /// that was tried first: **publishing does not rewrite an address constant
    /// in a function body**, so `@cosmic_jump_badges` is still `0x0` inside
    /// the published package and every note would have shared one domain. The
    /// local-network run found it; see decision L in `../../../DECISIONS.md`.
    domain: address,
    /// Which badges an address has minted, one bit per type.
    ///
    /// The contract cannot ask what a wallet owns - Move cannot enumerate an
    /// address's objects - so this row is the only way it can know, which is
    /// why it is written in the same transaction as the mint.
    minted: Table<address, u8>,
    /// Every accepted eligibility-signing public key, 32 raw bytes each.
    ///
    /// A **set**, from the first day, because this package is published with
    /// an additive-only upgrade policy: a contract that stored one key could
    /// never have it replaced, and a leaked signing key would be a contract
    /// that minted for anybody for ever. See amendment 7 §7.7.2.
    keys: VecSet<vector<u8>>,
    climber_minted: u64,
    summit_minted: u64,
    /// The stop switch (§8.8.5). An additive-only package can only have the
    /// emergency controls that were designed into it, and this is one of two.
    paused: bool,
    /// Which package version may mint against this registry (`VERSION`).
    version: u64,
}

public struct BadgeMinted has copy, drop {
    badge: ID,
    owner: address,
    kind: u8,
    number: u64,
}

public struct KeyAdded has copy, drop { key: vector<u8> }
public struct KeyRemoved has copy, drop { key: vector<u8> }
public struct MintingPaused has copy, drop {}
public struct MintingResumed has copy, drop {}

/// Claims the `Publisher`, mints one `AdminCap`, and shares the registry.
///
/// The registry is shared so that any wallet can mint against it. It starts
/// with **no accepted keys**, which means it starts refusing every mint: the
/// eligibility key is added in the transaction after the publish, so there is
/// no window in which the contract would accept a note nobody meant it to.
fun init(otw: REGISTRY, ctx: &mut TxContext) {
    transfer::public_transfer(package::claim(otw, ctx), ctx.sender());
    transfer::public_transfer(AdminCap { id: object::new(ctx) }, ctx.sender());
    let id = object::new(ctx);
    // The domain separator is this registry's own id, read off the UID before
    // the object is built around it.
    let domain = id.to_address();
    transfer::share_object(BadgeRegistry {
        id,
        domain,
        minted: table::new(ctx),
        keys: vec_set::empty(),
        climber_minted: 0,
        summit_minted: 0,
        paused: false,
        version: VERSION,
    });
}

/* --------------------------------------------- the admin capability */

/// Accepts one more eligibility-signing key.
public fun add_key(registry: &mut BadgeRegistry, _cap: &AdminCap, key: vector<u8>) {
    assert!(key.length() == PUBLIC_KEY_BYTES, EKeyLength);
    assert!(!registry.keys.contains(&key), EKeyAlreadyAccepted);
    registry.keys.insert(key);
    event::emit(KeyAdded { key });
}

/// Stops accepting one.
///
/// Removing every key stops every mint, because there is then no signature the
/// contract will accept. That is the second of the two emergency controls
/// §8.8.5 designs in, and it needs no upgrade.
public fun remove_key(registry: &mut BadgeRegistry, _cap: &AdminCap, key: vector<u8>) {
    assert!(registry.keys.contains(&key), EUnknownKey);
    registry.keys.remove(&key);
    event::emit(KeyRemoved { key });
}

/// Stops every mint, or starts them again. One transaction, no upgrade.
public fun set_paused(registry: &mut BadgeRegistry, _cap: &AdminCap, paused: bool) {
    registry.paused = paused;
    if (paused) event::emit(MintingPaused {}) else event::emit(MintingResumed {});
}

/* ------------------------------------------------- the eligibility note */

/// The note's bytes, rebuilt from what the contract knows rather than taken
/// from the caller (amendment 8 §8.8.6).
///
/// ```
/// note = "cosmic-jump/yeti-badge/v1"   25 bytes, ASCII
///      || this registry's object id     32 bytes
///      || badge kind                     1 byte
///      || minter address                32 bytes
///      || expires at                     8 bytes, u64 big-endian, unix ms
///                                      ---------
///                                        98 bytes
/// ```
///
/// Fixed width, fixed order, no delimiters needed - the same shape
/// `packages/verifier/src/record.ts` uses, and for the same reason: two
/// encoders disagreeing about a separator would be two different messages
/// over one signature.
///
/// **The registry's id is the domain separator that stops a note crossing
/// deployments.** The same eligibility key will sign for Mainnet at Y3, and a
/// note with nothing deployment-specific in it would be a note the Mainnet
/// package also accepted - so a Testnet note, signed for a test eligibility,
/// could mint a real badge. Each publish creates exactly one registry, so a
/// note is good against exactly one package on exactly one network.
public fun note(
    registry: &BadgeRegistry,
    kind: u8,
    who: address,
    expires_at_ms: u64,
): vector<u8> {
    assert!(kind == KIND_CLIMBER || kind == KIND_SUMMIT, EUnknownKind);
    let mut message = NOTE_LABEL;
    message.append(registry.domain.to_bytes());
    message.push_back(kind);
    message.append(who.to_bytes());
    message.append(u64_be(expires_at_ms));
    message
}

/// Eight bytes, most significant first. `node:crypto` writes the same.
fun u64_be(value: u64): vector<u8> {
    vector::tabulate!(8, |index| (((value >> (((7 - index) * 8) as u8)) & 0xff) as u8))
}

/// Whether the note verifies against **some** key in the accepted set.
///
/// A set, so a key being rotated means both halves work for as long as the
/// owner leaves both in. An empty set answers false for everything, which is
/// how removing every key stops every mint.
public fun accepts(registry: &BadgeRegistry, signature: &vector<u8>, message: &vector<u8>): bool {
    let mut accepted = false;
    registry.keys.keys().do_ref!(|key| {
        if (!accepted && ed25519::ed25519_verify(signature, key, message)) accepted = true;
    });
    accepted
}

/* --------------------------------------------------------- the mint */

/// The five checks, and the registry row, for one mint.
///
/// `public(package)` so that only this package's two badge modules can reach
/// it: a mint is `mint_yeti_climber` or the other one, never a call anybody
/// composes themselves.
///
/// Returns the badge's mint number and the moment it was minted, which are the
/// two fields the badge object stores.
public(package) fun claim(
    registry: &mut BadgeRegistry,
    kind: u8,
    signature: vector<u8>,
    expires_at_ms: u64,
    clock: &Clock,
    ctx: &TxContext,
): (u64, u64) {
    // 0. This package version is the registry's own (finding F1).
    assert!(registry.version == VERSION, EWrongVersion);

    // 1. The stop switch.
    assert!(!registry.paused, EPaused);

    // 2. The expiry, against the chain's own clock rather than anything the
    //    caller said the time was.
    let now_ms = clock.timestamp_ms();
    assert!(now_ms <= expires_at_ms, ENoteExpired);
    //    And not for too long (finding F5).
    assert!(expires_at_ms - now_ms <= MAX_NOTE_LIFETIME_MS, ENoteTooLong);

    // 3. The signature, over a message rebuilt from this registry's own id,
    //    this mint's own kind byte and `ctx.sender()`. The sender is never a
    //    parameter, so the only address a mint can be for is the one paying
    //    for it; and because the kind byte is the caller module's own, a note
    //    for the other badge simply does not verify - which is check 5, with
    //    no separate code to get wrong.
    let who = ctx.sender();
    assert!(registry.accepts(&signature, &registry.note(kind, who, expires_at_ms)), EBadNote);

    // 4. One of each per wallet, enforced here because the server enforcing it
    //    would be a limit that failed open the moment the server was wrong.
    let bit = if (kind == KIND_CLIMBER) BIT_CLIMBER else BIT_SUMMIT;
    if (!registry.minted.contains(who)) registry.minted.add(who, 0);
    let held = registry.minted.borrow_mut(who);
    assert!(*held & bit == 0, EAlreadyMinted);
    *held = *held | bit;

    let number = if (kind == KIND_CLIMBER) {
        registry.climber_minted = registry.climber_minted + 1;
        registry.climber_minted
    } else {
        registry.summit_minted = registry.summit_minted + 1;
        registry.summit_minted
    };

    (number, now_ms)
}

/// Said once, by the module that holds the registry, so that the two badge
/// modules emit the same event.
public(package) fun announce(badge: ID, owner: address, kind: u8, number: u64) {
    event::emit(BadgeMinted { badge, owner, kind, number });
}

/* ------------------------------------------------------- what it holds */

public fun kind_climber(): u8 { KIND_CLIMBER }
public fun kind_summit(): u8 { KIND_SUMMIT }
public fun note_label(): vector<u8> { NOTE_LABEL }

/// The note's domain separator, which is this registry's own object id. The
/// server reads it from its configuration rather than from here, and a
/// mismatch is a note the contract refuses - so this getter exists for a
/// reader checking that the two agree.
public fun domain(registry: &BadgeRegistry): address { registry.domain }

public fun paused(registry: &BadgeRegistry): bool { registry.paused }
public fun version(registry: &BadgeRegistry): u64 { registry.version }
public fun package_version(): u64 { VERSION }
public fun max_note_lifetime_ms(): u64 { MAX_NOTE_LIFETIME_MS }
public fun climber_minted(registry: &BadgeRegistry): u64 { registry.climber_minted }
public fun summit_minted(registry: &BadgeRegistry): u64 { registry.summit_minted }
public fun accepted_keys(registry: &BadgeRegistry): u64 { registry.keys.length() }
public fun accepts_key(registry: &BadgeRegistry, key: &vector<u8>): bool {
    registry.keys.contains(key)
}

/// Whether one wallet has already minted one badge type.
public fun has_minted(registry: &BadgeRegistry, who: address, kind: u8): bool {
    assert!(kind == KIND_CLIMBER || kind == KIND_SUMMIT, EUnknownKind);
    if (!registry.minted.contains(who)) return false;
    let bit = if (kind == KIND_CLIMBER) BIT_CLIMBER else BIT_SUMMIT;
    *registry.minted.borrow(who) & bit != 0
}

/* ------------------------------------------------------------ testing */

/// The registry and its capability, without the `Publisher` an `init` claims.
///
/// `init` cannot be called from a test, and the Displays are not what a unit
/// test is for - they are checked on a local network and on Testnet (§8.8.16).
///
/// **`domain` is a parameter here and nowhere else.** A test cannot choose a
/// `UID`, so a registry whose domain was its own id would have a different
/// domain on every run and the signatures in `vectors.move` could not be
/// constants. The real `init` takes it from the registry's own id, and no
/// function changes it afterwards.
#[test_only]
public fun new_for_testing(domain: address, ctx: &mut TxContext): (BadgeRegistry, AdminCap) {
    (
        BadgeRegistry {
            id: object::new(ctx),
            domain,
            minted: table::new(ctx),
            keys: vec_set::empty(),
            climber_minted: 0,
            summit_minted: 0,
            paused: false,
            version: VERSION,
        },
        AdminCap { id: object::new(ctx) },
    )
}

/// The real `init`, for the one test that checks the domain it sets is the
/// registry's own id. The witness comes from `test_utils`.
#[test_only]
public fun init_for_testing(otw: REGISTRY, ctx: &mut TxContext) {
    init(otw, ctx);
}

/// Moves a registry's version, so a test can stand in for a future upgrade.
#[test_only]
public fun set_version_for_testing(registry: &mut BadgeRegistry, version: u64) {
    registry.version = version;
}

#[test_only]
public fun share_for_testing(registry: BadgeRegistry) {
    transfer::share_object(registry);
}
