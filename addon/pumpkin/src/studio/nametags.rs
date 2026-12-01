//! Studio nametags on Pumpkin: a text display riding each player that a nametag file picks, like the Paper add-on.
//! It isn't saved with the world; the normal name is hidden with a team on every viewer's scoreboard.

use super::{Studio, Who, render, values};
use pumpkin_plugin_api::scoreboard::NametagVisibility;
use pumpkin_plugin_api::world::Entity;
use pumpkin_plugin_api::{
    BillboardMode, DisplayTransformation, EntityDisplayExt, EntityType, Player, Quaternionf, Server, TeamSettingsBuilder, Vector3f,
};
use serde_json::Value;
use std::collections::HashSet;
use studio_format::fields::{self, Data};

/// The team that hides the normal name of players with one of ours.
const TEAM: &str = "monolab_nametag";

/// One player's tag: the display riding them and the file contents it was made from.
pub struct Tag {
    entity: Entity,
    made_from: String,
}

impl Studio {
    /// Every half second: puts up, refreshes or takes down each player's tag.
    pub(super) async fn tick_nametags(&mut self, server: &Server, players: &[(Player, Who)]) {
        let mut hide = HashSet::new();
        let online: HashSet<&str> = players.iter().map(|(_, who)| who.uuid.as_str()).collect();
        let gone: Vec<String> = self.nametags.keys().filter(|uuid| !online.contains(uuid.as_str())).cloned().collect();
        for uuid in gone {
            self.take_nametag(&uuid);
        }
        let step = self.ticks / super::TICK_EVERY;
        for (player, who) in players {
            let Some(one) = self.pick("nametag", Some(player), &who.world) else {
                self.take_nametag(&who.uuid);
                continue;
            };
            if one.get("hideVanilla").and_then(Value::as_bool) != Some(false) {
                hide.insert(player.get_name());
            }
            let every = (fields::number(&one, "refreshTicks", 20, 10, 1200) as u64 / super::TICK_EVERY).max(1);
            self.show_nametag(server, player, who, &one, step.is_multiple_of(every)).await;
        }
        self.nametag_teams(players, &hide);
    }

    async fn show_nametag(&mut self, server: &Server, player: &Player, who: &Who, data: &Data, refresh: bool) {
        let made_from = serde_json::to_string(data).unwrap_or_default();
        let body = player.as_entity();
        let riding = self.nametags.get(&who.uuid).is_some_and(|tag| {
            tag.made_from == made_from
                && tag.entity.is_valid()
                && body.get_passengers().iter().any(|rider| rider.get_id() == tag.entity.get_id())
        });
        let lines = fields::lines(data, "lines").join("<newline>");
        let text = (!riding || refresh).then(|| render(&self.vars_in(&lines, Some(player)), &values(server, Some(who))));
        if !riding {
            self.take_nametag(&who.uuid);
            if player.get_health() <= 0.0 {
                return;
            }
            let entity = body.get_world().spawn_entity(EntityType::TextDisplay, body.get_position()).await;
            entity.set_saves_to_disk(false);
            style(&entity, data);
            if let Some(display) = entity.as_text_display()
                && let Some(shown) = text
            {
                display.set_text(shown);
            }
            body.add_passenger(copy(&entity)).await;
            if data.get("seeOwn").and_then(Value::as_bool) != Some(true) {
                player.hide_entity(copy(&entity));
            }
            self.nametags.insert(who.uuid.clone(), Tag { entity, made_from });
            return;
        }
        let shown = text;
        let Some(tag) = self.nametags.get(&who.uuid) else { return };
        let Some(display) = tag.entity.as_text_display() else { return };
        if let Some(shown) = shown {
            display.set_text(shown);
        }
        if data.get("hideWhenSneaking").and_then(Value::as_bool) != Some(false) {
            let sneaking = player.is_sneaking();
            display.set_text_opacity(if sneaking { 64 } else { -1 });
            display.set_see_through(!sneaking && data.get("seeThrough").and_then(Value::as_bool) == Some(true));
        }
    }

    pub(super) fn take_nametag(&mut self, uuid: &str) {
        if let Some(tag) = self.nametags.remove(uuid)
            && tag.entity.is_valid()
        {
            tag.entity.remove();
        }
    }

    /// Puts `names` in the hiding team on every online player's scoreboard and takes out who no longer needs it.
    fn nametag_teams(&mut self, players: &[(Player, Who)], names: &HashSet<String>) {
        let gone: Vec<String> = self.nametag_hidden.difference(names).cloned().collect();
        for (player, _) in players {
            let Some(java) = player.as_java() else { continue };
            let board = java.get_scoreboard();
            if board.get_team(TEAM).is_none() {
                if names.is_empty() {
                    continue;
                }
                board.create_team(TEAM, TeamSettingsBuilder::new().nametag_visibility(NametagVisibility::Never).build());
            }
            for name in &gone {
                if board.get_player_team(name).as_deref() == Some(TEAM) {
                    board.remove_player_from_team(TEAM, name);
                }
            }
            for name in names {
                // A player already on another team (the sidebar's or a plugin's) keeps it.
                if board.get_player_team(name).is_none() {
                    board.add_player_to_team(TEAM, name);
                }
            }
            if names.is_empty() {
                board.remove_team(TEAM);
            }
        }
        self.nametag_hidden = names.clone();
    }

    /// When the add-on stops: every tag down and the names back.
    pub(super) fn stop_nametags(&mut self, server: &Server) {
        for uuid in self.nametags.keys().cloned().collect::<Vec<_>>() {
            self.take_nametag(&uuid);
        }
        for player in server.get_all_players() {
            if let Some(java) = player.as_java() {
                let board = java.get_scoreboard();
                if board.get_team(TEAM).is_some() {
                    board.remove_team(TEAM);
                }
            }
        }
        self.nametag_hidden.clear();
    }
}

/// A second handle to the same entity, for calls that take one.
fn copy(entity: &Entity) -> Entity {
    entity.as_display().map(|display| display.get_entity()).expect("a text display")
}

fn style(entity: &Entity, data: &Data) {
    let flag = |key: &str| data.get(key).and_then(Value::as_bool);
    if let Some(display) = entity.as_display() {
        display.set_billboard(BillboardMode::Center);
        let scale = data.get("scale").and_then(Value::as_f64).filter(|one| one.is_finite()).unwrap_or(1.0).clamp(0.1, 4.0) as f32;
        let height = data.get("height").and_then(Value::as_f64).filter(|one| one.is_finite()).unwrap_or(0.3).clamp(-2.0, 4.0) as f32;
        display.set_transformation(DisplayTransformation {
            translation: Vector3f { x: 0.0, y: height, z: 0.0 },
            left_rotation: Quaternionf { x: 0.0, y: 0.0, z: 0.0, w: 1.0 },
            scale: Vector3f { x: scale, y: scale, z: scale },
            right_rotation: Quaternionf { x: 0.0, y: 0.0, z: 0.0, w: 1.0 },
        });
    }
    if let Some(text) = entity.as_text_display() {
        text.set_shadow(flag("shadow") == Some(true));
        text.set_see_through(flag("seeThrough") == Some(true));
        if flag("background") == Some(false) {
            text.set_default_background(false);
            text.set_background(0);
        }
    }
}
