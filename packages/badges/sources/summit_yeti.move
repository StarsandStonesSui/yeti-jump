/// The Summit Yeti badge: one verified Yeti Jump climb that reached the true
/// summit (amendment 8 §8.2.5).
///
/// **The secret one** (§8.7). Nothing a player can see before they reach the
/// summit may mention it - not the pages, not the bundle, not an answer from
/// any route a player can reach. This module's name, its type's name, its
/// function's name and its Walrus address appear in the verifier and on the
/// chain and nowhere a player downloads, and a test fails the build if any of
/// them turns up in the client's source or its build.
///
/// **What cannot be kept, said here as well as in §8.7.2:** from the moment
/// this type's Display is published it is a shared object on a public chain,
/// so its name, its description and its picture are public to anybody who
/// looks at the chain. What the secrecy buys is that no player learns of the
/// badge *from the game* before earning it. Nobody should plan as though it
/// were more.
///
/// Soulbound by ability, exactly as `yeti_climber` is: `key` and not `store`.
module cosmic_jump_badges::summit_yeti;

use cosmic_jump_badges::registry::{Self, BadgeRegistry};
use std::string::String;
use sui::clock::Clock;
use sui::display_registry::{Self, DisplayCap, DisplayRegistry};
use sui::package::Publisher;

public struct SummitYeti has key {
    id: UID,
    number: u64,
    minted_at_ms: u64,
}

/// Mints this wallet's Summit Yeti badge against a note the server signed.
///
/// The same five checks as the other badge, in the same place, because they
/// are `registry::claim`'s and neither module has one of its own. The kind
/// byte is this module's, so a Yeti Climber note presented here does not
/// verify.
#[allow(lint(self_transfer))]
public fun mint_summit_yeti(
    registry: &mut BadgeRegistry,
    signature: vector<u8>,
    expires_at_ms: u64,
    clock: &Clock,
    ctx: &mut TxContext,
) {
    let (number, minted_at_ms) = registry.claim(
        registry::kind_summit(),
        signature,
        expires_at_ms,
        clock,
        ctx,
    );
    let badge = SummitYeti { id: object::new(ctx), number, minted_at_ms };
    registry::announce(object::id(&badge), ctx.sender(), registry::kind_summit(), number);
    transfer::transfer(badge, ctx.sender());
}

/// This type's Display, pointing at its own Walrus blob (§8.8.9).
public fun create_display(
    displays: &mut DisplayRegistry,
    publisher: &mut Publisher,
    image_url: String,
    project_url: String,
    ctx: &mut TxContext,
): DisplayCap<SummitYeti> {
    let (mut display, cap) = display_registry::new_with_publisher<SummitYeti>(
        displays,
        publisher,
        ctx,
    );
    display_registry::set(&mut display, &cap, b"name".to_string(), b"Summit Yeti #{number}".to_string());
    display_registry::set(
        &mut display,
        &cap,
        b"description".to_string(),
        b"For reaching the true summit of Yeti Jump. Soulbound: it stays in the wallet that earned it.".to_string(),
    );
    display_registry::set(&mut display, &cap, b"image_url".to_string(), image_url);
    display_registry::set(&mut display, &cap, b"project_url".to_string(), project_url);
    display_registry::share(display);
    cap
}

public fun number(badge: &SummitYeti): u64 { badge.number }
public fun minted_at_ms(badge: &SummitYeti): u64 { badge.minted_at_ms }
