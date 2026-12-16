/// The Yeti Climber badge: ten verified Yeti Jump climbs, any height
/// (amendment 8 §8.2.5).
///
/// **It is not a secret.** It is described openly on every profile, in its
/// locked slot, with the progress towards it, because it is the badge that
/// tells a new player there is something to earn (§8.7.3).
///
/// **It is soulbound**: `key` and not `store`. An object without `store`
/// cannot be passed to `transfer::public_transfer`, cannot be wrapped inside
/// another object, cannot go into a `Table`, a `Bag` or a Kiosk, and cannot be
/// listed on a marketplace, because every one of those requires `store`. The
/// only code that can move it is this module, and this module has no function
/// that does. See §8.8.2, including what that costs.
module cosmic_jump_badges::yeti_climber;

use cosmic_jump_badges::registry::{Self, BadgeRegistry};
use std::string::String;
use sui::clock::Clock;
use sui::display_registry::{Self, DisplayCap, DisplayRegistry};
use sui::package::Publisher;

public struct YetiClimber has key {
    id: UID,
    /// 1 for the first ever minted, 2 for the second. The registry counts.
    number: u64,
    /// Unix milliseconds, from the chain's own clock at the moment of minting.
    minted_at_ms: u64,
}

/// Mints this wallet's Yeti Climber badge against a note the server signed.
///
/// Every check is `registry::claim`'s, so this module and the other one cannot
/// drift apart in what they accept. The sender is never a parameter: it is
/// `ctx.sender()`, so the only address a mint can be for is the one paying for
/// it.
///
/// **It transfers rather than returning the badge**, which is the one place
/// this package departs from the house rule that a public function returns its
/// object and lets the caller decide. The reason is soulbound: a `key`-only
/// object handed back to a programmable transaction is a value that
/// transaction has no way to consume - `public_transfer` needs `store` - so
/// the call would always abort with `UnusedValueWithoutDrop`. A soulbound
/// badge has exactly one correct destination and this sends it there.
#[allow(lint(self_transfer))]
public fun mint_yeti_climber(
    registry: &mut BadgeRegistry,
    signature: vector<u8>,
    expires_at_ms: u64,
    clock: &Clock,
    ctx: &mut TxContext,
) {
    let (number, minted_at_ms) = registry.claim(
        registry::kind_climber(),
        signature,
        expires_at_ms,
        clock,
        ctx,
    );
    let badge = YetiClimber { id: object::new(ctx), number, minted_at_ms };
    registry::announce(object::id(&badge), ctx.sender(), registry::kind_climber(), number);
    transfer::transfer(badge, ctx.sender());
}

/// Creates this type's Display and shares it, returning the capability that
/// can change it later (amendment 8 §8.8.9).
///
/// Display **V2**: `sui::display_registry`, whose `DisplayRegistry` is the
/// shared system object at `0xd`. Not the legacy `sui::display`.
///
/// `image_url` is a parameter rather than a constant because it is a Walrus
/// address that is not known when this code is written, and because the
/// returned `DisplayCap` re-pointing it at a renewed or re-uploaded blob is
/// what stops an expired blob being a dead end (§8.8.8).
///
/// Called once, in the transaction after the publish - `init` cannot take a
/// shared object as an argument, so the `Publisher` it claims is used here.
public fun create_display(
    displays: &mut DisplayRegistry,
    publisher: &mut Publisher,
    image_url: String,
    project_url: String,
    ctx: &mut TxContext,
): DisplayCap<YetiClimber> {
    let (mut display, cap) = display_registry::new_with_publisher<YetiClimber>(
        displays,
        publisher,
        ctx,
    );
    display_registry::set(&mut display, &cap, b"name".to_string(), b"Yeti Climber #{number}".to_string());
    display_registry::set(
        &mut display,
        &cap,
        b"description".to_string(),
        b"Ten verified climbs in Yeti Jump. Soulbound: it stays in the wallet that earned it.".to_string(),
    );
    display_registry::set(&mut display, &cap, b"image_url".to_string(), image_url);
    display_registry::set(&mut display, &cap, b"project_url".to_string(), project_url);
    display_registry::share(display);
    cap
}

public fun number(badge: &YetiClimber): u64 { badge.number }
public fun minted_at_ms(badge: &YetiClimber): u64 { badge.minted_at_ms }
