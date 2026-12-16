/// The badge contract's unit tests (amendment 8 §8.8.16).
///
/// Every signature here was made by the server's own `EligibilitySigner`, out
/// in `tools/badges/src/vectors.ts`, because Move can verify a signature and
/// cannot make one. `vectors.move` is generated and a Node test fails if it
/// drifts from what the production signer would write.
///
/// The `Clock` is a test clock set to `NOW_MS`, and the live notes expire five
/// minutes after it, so nothing here depends on wall-clock time.
///
/// **On the cleanup in the `expected_failure` tests.** Each one ends with a
/// call to `after_the_abort`, which never runs. Move's linear types are
/// checked **statically**: a value a test took has to be consumed on every
/// path, including the path that aborts before reaching the end. So those
/// lines are there for the compiler, not for the test, and they are named so
/// that nobody reads them as something the test relies on.
#[test_only]
module cosmic_jump_badges::badges_tests;

use cosmic_jump_badges::registry::{Self, AdminCap, BadgeRegistry};
use cosmic_jump_badges::summit_yeti::{Self, SummitYeti};
use cosmic_jump_badges::vectors;
use cosmic_jump_badges::yeti_climber::{Self, YetiClimber};
use std::unit_test::{assert_eq, destroy};
use sui::clock::{Self, Clock};
use sui::test_scenario::{Self, Scenario};

const ALICE: address = @0xa11ce;
const BOB: address = @0xb0b;

/// The domain the test registry is built with, and the one every signature in
/// `vectors.move` was made over. On a real chain the domain is the registry's
/// own object id, which a test cannot choose - so `new_for_testing` takes it.
const TEST_DOMAIN: address = @0xdefaced;

/// The moment the test clock is set to, and the moment the live notes expire.
/// Both come from `tools/badges/src/vectors.ts`, which signed against them.
const NOW_MS: u64 = 1_764_000_000_000;
const LIVE_UNTIL_MS: u64 = 1_764_000_300_000;
const EXPIRED_AT_MS: u64 = 1_763_999_999_999;

/// A scenario with the registry shared, key A accepted, and a clock at `NOW_MS`.
///
/// `init` cannot be called from a test, so `new_for_testing` builds the same
/// registry without the `Publisher` - the Displays are checked on a local
/// network and on Testnet, not here.
fun begin(): Scenario {
    let mut scenario = test_scenario::begin(ALICE);
    {
        let ctx = scenario.ctx();
        let (mut badges, cap) = registry::new_for_testing(TEST_DOMAIN, ctx);
        badges.add_key(&cap, vectors::key_a());
        registry::share_for_testing(badges);
        transfer::public_transfer(cap, ALICE);

        let mut time = clock::create_for_testing(ctx);
        time.set_for_testing(NOW_MS);
        clock::share_for_testing(time);
    };
    scenario.next_tx(ALICE);
    scenario
}

fun take(scenario: &Scenario): (BadgeRegistry, Clock) {
    (scenario.take_shared<BadgeRegistry>(), scenario.take_shared<Clock>())
}

fun give_back(badges: BadgeRegistry, time: Clock, scenario: Scenario) {
    test_scenario::return_shared(badges);
    test_scenario::return_shared(time);
    scenario.end();
}

/// Never reached. See the module comment: the compiler wants every value
/// consumed on every path, and an `expected_failure` test's path aborts.
fun after_the_abort(badges: BadgeRegistry, time: Clock, scenario: Scenario) {
    give_back(badges, time, scenario);
}

/* ------------------------------------------------- a valid note mints */

#[test]
fun a_valid_note_mints_the_climber_badge() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    assert_eq!(badges.climber_minted(), 1);
    assert!(badges.has_minted(ALICE, registry::kind_climber()));
    assert!(!badges.has_minted(ALICE, registry::kind_summit()));
    test_scenario::return_shared(badges);
    test_scenario::return_shared(time);

    scenario.next_tx(ALICE);
    let badge = scenario.take_from_sender<YetiClimber>();
    assert_eq!(badge.number(), 1);
    assert_eq!(badge.minted_at_ms(), NOW_MS);
    scenario.return_to_sender(badge);
    scenario.end();
}

#[test]
fun a_valid_note_mints_the_summit_badge() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    summit_yeti::mint_summit_yeti(
        &mut badges,
        vectors::summit_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    assert_eq!(badges.summit_minted(), 1);
    assert_eq!(badges.climber_minted(), 0);
    test_scenario::return_shared(badges);
    test_scenario::return_shared(time);

    scenario.next_tx(ALICE);
    let badge = scenario.take_from_sender<SummitYeti>();
    assert_eq!(badge.number(), 1);
    assert_eq!(badge.minted_at_ms(), NOW_MS);
    scenario.return_to_sender(badge);
    scenario.end();
}

/// One wallet may hold **both**, which is the rule: one of each, not one.
#[test]
fun one_wallet_mints_both_types() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    summit_yeti::mint_summit_yeti(
        &mut badges,
        vectors::summit_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    assert_eq!(badges.climber_minted(), 1);
    assert_eq!(badges.summit_minted(), 1);
    assert!(badges.has_minted(ALICE, registry::kind_climber()));
    assert!(badges.has_minted(ALICE, registry::kind_summit()));
    give_back(badges, time, scenario);
}

/// Two wallets, two badges of the same type, numbered in the order they came.
#[test]
fun two_wallets_each_mint_the_same_type() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    test_scenario::return_shared(badges);
    test_scenario::return_shared(time);

    scenario.next_tx(BOB);
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_bob(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    assert_eq!(badges.climber_minted(), 2);
    assert!(badges.has_minted(BOB, registry::kind_climber()));
    test_scenario::return_shared(badges);
    test_scenario::return_shared(time);

    scenario.next_tx(BOB);
    let badge = scenario.take_from_sender<YetiClimber>();
    assert_eq!(badge.number(), 2);
    scenario.return_to_sender(badge);
    scenario.end();
}

/* ----------------------------------------------- one of each per wallet */

#[test, expected_failure(abort_code = registry::EAlreadyMinted, location = registry)]
fun a_second_climber_badge_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

#[test, expected_failure(abort_code = registry::EAlreadyMinted, location = registry)]
fun a_second_summit_badge_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    summit_yeti::mint_summit_yeti(
        &mut badges,
        vectors::summit_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    summit_yeti::mint_summit_yeti(
        &mut badges,
        vectors::summit_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

/* ----------------------------------------------------- bad notes */

/// Bob's note in Alice's hands mints nothing: the contract rebuilds the
/// message around `ctx.sender()`, so the signature is over somebody else.
#[test, expected_failure(abort_code = registry::EBadNote, location = registry)]
fun a_note_for_another_address_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_bob(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

#[test, expected_failure(abort_code = registry::EBadNote, location = registry)]
fun a_bad_signature_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::rubbish_signature(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

#[test, expected_failure(abort_code = registry::ENoteExpired, location = registry)]
fun an_expired_note_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice_expired(),
        EXPIRED_AT_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

/// A Yeti Climber note presented to the Summit mint. There is no separate
/// "wrong type" check: the kind byte is the mint function's own, so the
/// signature simply does not verify.
#[test, expected_failure(abort_code = registry::EBadNote, location = registry)]
fun a_note_for_the_wrong_badge_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    summit_yeti::mint_summit_yeti(
        &mut badges,
        vectors::climber_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

/// And the other way round, so neither note is usable at the other mint.
#[test, expected_failure(abort_code = registry::EBadNote, location = registry)]
fun a_summit_note_cannot_mint_a_climber_badge() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::summit_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

/// The expiry the caller passes has to be the one that was signed, so lying
/// about it to get past the clock fails the signature instead.
#[test, expected_failure(abort_code = registry::EBadNote, location = registry)]
fun an_expiry_that_was_not_signed_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice(),
        LIVE_UNTIL_MS + 1,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

/* ------------------------------------------------------- the key set */

#[test, expected_failure(abort_code = registry::EBadNote, location = registry)]
fun a_note_signed_by_a_removed_key_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    let cap = scenario.take_from_sender<AdminCap>();
    badges.remove_key(&cap, vectors::key_a());
    assert_eq!(badges.accepted_keys(), 0);
    scenario.return_to_sender(cap);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

#[test]
fun a_note_signed_by_a_newly_added_key_is_accepted() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    let cap = scenario.take_from_sender<AdminCap>();
    badges.add_key(&cap, vectors::key_b());
    assert_eq!(badges.accepted_keys(), 2);
    assert!(badges.accepts_key(&vectors::key_b()));
    scenario.return_to_sender(cap);

    // Signed by key B, which was not accepted when the scenario began.
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice_from_key_b(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    assert_eq!(badges.climber_minted(), 1);
    give_back(badges, time, scenario);
}

/// Removing one of two keys leaves the other working, which is what makes a
/// rotation a rotation rather than an outage.
#[test]
fun removing_one_of_two_keys_leaves_the_other() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    let cap = scenario.take_from_sender<AdminCap>();
    badges.add_key(&cap, vectors::key_b());
    badges.remove_key(&cap, vectors::key_a());
    assert_eq!(badges.accepted_keys(), 1);
    assert!(!badges.accepts_key(&vectors::key_a()));
    scenario.return_to_sender(cap);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice_from_key_b(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    assert_eq!(badges.climber_minted(), 1);
    give_back(badges, time, scenario);
}

#[test, expected_failure(abort_code = registry::EKeyLength, location = registry)]
fun a_key_that_is_not_32_bytes_is_refused() {
    let scenario = begin();
    let (mut badges, time) = take(&scenario);
    let cap = scenario.take_from_sender<AdminCap>();
    badges.add_key(&cap, vector[1u8, 2u8, 3u8]);
    destroy(cap);
    after_the_abort(badges, time, scenario);
}

#[test, expected_failure(abort_code = registry::EKeyAlreadyAccepted, location = registry)]
fun the_same_key_cannot_be_added_twice() {
    let scenario = begin();
    let (mut badges, time) = take(&scenario);
    let cap = scenario.take_from_sender<AdminCap>();
    badges.add_key(&cap, vectors::key_a());
    destroy(cap);
    after_the_abort(badges, time, scenario);
}

#[test, expected_failure(abort_code = registry::EUnknownKey, location = registry)]
fun a_key_that_was_never_accepted_cannot_be_removed() {
    let scenario = begin();
    let (mut badges, time) = take(&scenario);
    let cap = scenario.take_from_sender<AdminCap>();
    badges.remove_key(&cap, vectors::key_b());
    destroy(cap);
    after_the_abort(badges, time, scenario);
}

/// **Only the admin capability can change the key set**, and in Move that is
/// not a check - it is the type system. `add_key`, `remove_key` and
/// `set_paused` each take an `&AdminCap`, and `AdminCap` has no public
/// constructor, so there is no way to call one of them without holding the
/// object: a wallet that does not have it cannot produce the argument. A test
/// cannot "try without the capability", because the call does not compile.
///
/// What is testable is the half that is a runtime fact: a wallet which is not
/// the publisher holds no `AdminCap`.
#[test]
fun only_the_publisher_holds_the_admin_capability() {
    let mut scenario = begin();
    assert!(scenario.has_most_recent_for_sender<AdminCap>());
    scenario.next_tx(BOB);
    assert!(!scenario.has_most_recent_for_sender<AdminCap>());
    scenario.end();
}

/* ---------------------------------------------------- the stop switch */

#[test, expected_failure(abort_code = registry::EPaused, location = registry)]
fun a_paused_registry_mints_nothing() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    let cap = scenario.take_from_sender<AdminCap>();
    badges.set_paused(&cap, true);
    assert!(badges.paused());
    scenario.return_to_sender(cap);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

#[test]
fun unpausing_lets_minting_start_again() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    let cap = scenario.take_from_sender<AdminCap>();
    badges.set_paused(&cap, true);
    badges.set_paused(&cap, false);
    assert!(!badges.paused());
    scenario.return_to_sender(cap);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    assert_eq!(badges.climber_minted(), 1);
    give_back(badges, time, scenario);
}

/* ------------------------------------------------------- soulbound */

/// **The badges cannot be transferred**, and this test is about *why* that is
/// true rather than about catching an attempt at runtime.
///
/// `YetiClimber` and `SummitYeti` have `key` and **not** `store`. Every way of
/// moving an object out of the wallet that minted it needs `store`:
/// `transfer::public_transfer`, wrapping it in another object, putting it in a
/// `Table` or a `Bag`, placing it in a Kiosk, listing it on a marketplace. So
/// an attempt to transfer one **does not compile** - there is no test that can
/// run it, which is the strongest statement available. These are the attempts,
/// kept as comments because uncommenting any of them fails the build:
///
/// ```
/// transfer::public_transfer(badge, BOB);   // YetiClimber lacks `store`
/// let wrapper = Wrapper { id, badge };     // a struct field needs `store`
/// table.add(BOB, badge);                   // a table value needs `store`
/// ```
///
/// What is testable is the other half: this package publishes no function that
/// moves a badge. The two mint functions transfer to `ctx.sender()` and
/// nothing else in either module takes a badge by value, so once minted there
/// is no call that can move one. This test asserts the observable consequence.
#[test]
fun a_minted_badge_stays_with_the_wallet_that_minted_it() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    test_scenario::return_shared(badges);
    test_scenario::return_shared(time);

    scenario.next_tx(ALICE);
    assert!(scenario.has_most_recent_for_sender<YetiClimber>());
    scenario.next_tx(BOB);
    assert!(!scenario.has_most_recent_for_sender<YetiClimber>());

    // And Alice still has it: nothing took it away.
    scenario.next_tx(ALICE);
    assert!(scenario.has_most_recent_for_sender<YetiClimber>());
    scenario.end();
}

/* ------------------------------------------------------- the note itself */

/// The label, pinned. One character's difference is a note the contract
/// refuses for ever, so this is the Move half of the pair - the other is in
/// `packages/verifier/test/eligibility.test.ts`.
#[test]
fun the_note_label_is_the_one_the_server_signs() {
    assert_eq!(registry::note_label(), b"cosmic-jump/yeti-badge/v1");
}

/// Ninety-eight bytes: 25 label, 32 domain, 1 kind, 32 address, 8 expiry.
#[test]
fun a_note_is_ninety_eight_bytes() {
    let mut scenario = begin();
    let (badges, time) = take(&scenario);
    assert_eq!(badges.note(registry::kind_climber(), ALICE, LIVE_UNTIL_MS).length(), 98);
    assert_eq!(badges.domain(), TEST_DOMAIN);
    give_back(badges, time, scenario);
}

/// The two kinds differ in exactly one byte, two wallets in thirty-two, and
/// two deployments in the thirty-two the domain occupies.
#[test]
fun the_two_badges_have_different_notes() {
    let mut scenario = begin();
    let (badges, time) = take(&scenario);
    let climber = badges.note(registry::kind_climber(), ALICE, LIVE_UNTIL_MS);
    let summit = badges.note(registry::kind_summit(), ALICE, LIVE_UNTIL_MS);
    assert!(climber != summit);
    assert!(climber != badges.note(registry::kind_climber(), BOB, LIVE_UNTIL_MS));
    assert!(climber != badges.note(registry::kind_climber(), ALICE, LIVE_UNTIL_MS + 1));
    give_back(badges, time, scenario);
}

/// Two registries with different domains build different notes for the same
/// wallet and the same badge. That is what stops a note crossing deployments,
/// and in particular what stops a Testnet note minting on Mainnet.
#[test]
fun two_deployments_have_different_notes() {
    let mut scenario = test_scenario::begin(ALICE);
    let (here, cap_here) = registry::new_for_testing(TEST_DOMAIN, scenario.ctx());
    let (elsewhere, cap_elsewhere) = registry::new_for_testing(@0xfeed, scenario.ctx());
    assert!(
        here.note(registry::kind_climber(), ALICE, LIVE_UNTIL_MS)
            != elsewhere.note(registry::kind_climber(), ALICE, LIVE_UNTIL_MS),
    );
    destroy(here);
    destroy(elsewhere);
    destroy(cap_here);
    destroy(cap_elsewhere);
    scenario.end();
}

#[test, expected_failure(abort_code = registry::EUnknownKind, location = registry)]
fun there_is_no_third_badge() {
    let mut scenario = begin();
    let (badges, time) = take(&scenario);
    badges.note(3, ALICE, LIVE_UNTIL_MS);
    after_the_abort(badges, time, scenario);
}

/// A fresh registry accepts nothing, so a publish followed by nothing mints
/// nothing: the key is added in the transaction after the publish, and there
/// is no window where the contract would take a note nobody meant it to.
#[test]
fun a_fresh_registry_accepts_no_keys() {
    let mut scenario = test_scenario::begin(ALICE);
    let (badges, cap) = registry::new_for_testing(TEST_DOMAIN, scenario.ctx());
    assert_eq!(badges.accepted_keys(), 0);
    assert!(!badges.accepts_key(&vectors::key_a()));
    assert!(!badges.paused());
    assert_eq!(badges.climber_minted(), 0);
    assert_eq!(badges.summit_minted(), 0);
    assert!(!badges.has_minted(ALICE, registry::kind_climber()));
    assert_eq!(badges.domain(), TEST_DOMAIN);
    destroy(badges);
    destroy(cap);
    scenario.end();
}

/* ------------------------------------- added in Y3, from the Move review */

/// **A Testnet note presented to the Mainnet registry** (finding F3): signed
/// by a key this registry accepts, for this wallet and this badge, but over
/// another registry's id. The two deployments' notes differ - that much was
/// already tested - and this is the test that the difference is refused.
#[test, expected_failure(abort_code = registry::EBadNote, location = registry)]
fun a_note_for_another_deployment_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice_other_deployment(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

#[test, expected_failure(abort_code = registry::EBadNote, location = registry)]
fun a_summit_note_for_another_deployment_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    summit_yeti::mint_summit_yeti(
        &mut badges,
        vectors::summit_for_alice_other_deployment(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

/// A note may expire at the very millisecond the chain reads (finding F4).
#[test]
fun a_note_expiring_this_millisecond_is_still_good() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice_expiring_now(),
        NOW_MS,
        &time,
        scenario.ctx(),
    );
    assert!(badges.has_minted(ALICE, registry::kind_climber()));
    give_back(badges, time, scenario);
}

/// A note good for longer than ten minutes is refused before its signature is
/// even read (finding F5): a server bug or a leaked key cannot hand out a
/// permission that lasts a year.
#[test, expected_failure(abort_code = registry::ENoteTooLong, location = registry)]
fun a_note_valid_for_too_long_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::rubbish_signature(),
        NOW_MS + registry::max_note_lifetime_ms() + 1,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

/// **A retired package version mints nothing** (finding F1). A future upgrade
/// moves the registry's version on; this version's mints then refuse, so a
/// broken mint function can actually be switched off.
#[test, expected_failure(abort_code = registry::EWrongVersion, location = registry)]
fun a_retired_version_cannot_mint_a_climber() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    assert_eq!(badges.version(), registry::package_version());
    badges.set_version_for_testing(registry::package_version() + 1);
    yeti_climber::mint_yeti_climber(
        &mut badges,
        vectors::climber_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

#[test, expected_failure(abort_code = registry::EWrongVersion, location = registry)]
fun a_retired_version_cannot_mint_a_summit() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    badges.set_version_for_testing(registry::package_version() + 1);
    summit_yeti::mint_summit_yeti(
        &mut badges,
        vectors::summit_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

/// The stop switch stops the Summit mint too (finding F4).
#[test, expected_failure(abort_code = registry::EPaused, location = registry)]
fun a_paused_registry_mints_no_summit() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    let cap = scenario.take_from_sender<AdminCap>();
    badges.set_paused(&cap, true);
    scenario.return_to_sender(cap);
    summit_yeti::mint_summit_yeti(
        &mut badges,
        vectors::summit_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

/// And so does removing every key.
#[test, expected_failure(abort_code = registry::EBadNote, location = registry)]
fun no_keys_mints_no_summit() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    let cap = scenario.take_from_sender<AdminCap>();
    badges.remove_key(&cap, vectors::key_a());
    scenario.return_to_sender(cap);
    summit_yeti::mint_summit_yeti(
        &mut badges,
        vectors::summit_for_alice(),
        LIVE_UNTIL_MS,
        &time,
        scenario.ctx(),
    );
    after_the_abort(badges, time, scenario);
}

/// A signature of the wrong length is a bad note, not a crash.
#[test, expected_failure(abort_code = registry::EBadNote, location = registry)]
fun an_empty_signature_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    yeti_climber::mint_yeti_climber(&mut badges, vector[], LIVE_UNTIL_MS, &time, scenario.ctx());
    after_the_abort(badges, time, scenario);
}

#[test, expected_failure(abort_code = registry::EBadNote, location = registry)]
fun a_sixty_five_byte_signature_is_refused() {
    let mut scenario = begin();
    let (mut badges, time) = take(&scenario);
    let mut long = vectors::climber_for_alice();
    long.push_back(0);
    yeti_climber::mint_yeti_climber(&mut badges, long, LIVE_UNTIL_MS, &time, scenario.ctx());
    after_the_abort(badges, time, scenario);
}

#[test, expected_failure(abort_code = registry::EUnknownKey, location = registry)]
fun a_thirty_three_byte_key_cannot_be_removed() {
    let scenario = begin();
    let (mut badges, time) = take(&scenario);
    let cap = scenario.take_from_sender<AdminCap>();
    let mut long = vectors::key_a();
    long.push_back(0);
    badges.remove_key(&cap, long);
    destroy(cap);
    after_the_abort(badges, time, scenario);
}

/// **The real `init`** sets the domain to the registry's own object id, starts
/// with no keys at the current version, and sends the publisher the
/// `AdminCap` and the `Publisher` (finding F4). This had only been checked on
/// a local network before.
#[test]
fun init_sets_the_domain_to_the_registrys_own_id() {
    let mut scenario = test_scenario::begin(ALICE);
    registry::init_for_testing(
        sui::test_utils::create_one_time_witness<registry::REGISTRY>(),
        scenario.ctx(),
    );
    scenario.next_tx(ALICE);
    let badges = scenario.take_shared<BadgeRegistry>();
    assert_eq!(badges.domain(), object::id_address(&badges));
    assert_eq!(badges.accepted_keys(), 0);
    assert_eq!(badges.version(), registry::package_version());
    assert!(!badges.paused());
    test_scenario::return_shared(badges);
    assert!(scenario.has_most_recent_for_sender<AdminCap>());
    assert!(scenario.has_most_recent_for_sender<sui::package::Publisher>());
    scenario.end();
}
