pub const OVER: &str = "#over";

const MOBS: &[(&str, &[&str])] = &[
    ("minecraft:zombie", &["entity/zombie/zombie.png"]),
    ("minecraft:husk", &["entity/zombie/husk.png"]),
    ("minecraft:drowned", &["entity/zombie/drowned.png"]),
    ("minecraft:skeleton", &["entity/skeleton/skeleton.png"]),
    ("minecraft:stray", &["entity/skeleton/stray.png"]),
    ("minecraft:wither_skeleton", &["entity/skeleton/wither_skeleton.png"]),
    ("minecraft:bogged", &["entity/skeleton/bogged.png"]),
    ("minecraft:parched", &["entity/skeleton/parched.png"]),
    ("minecraft:cow", &["entity/cow/cow_temperate.png", "entity/cow/temperate_cow.png", "entity/cow/cow.png"]),
    ("minecraft:mooshroom", &["entity/cow/mooshroom_red.png", "entity/cow/red_mooshroom.png"]),
    ("minecraft:pig", &["entity/pig/pig_temperate.png", "entity/pig/temperate_pig.png", "entity/pig/pig.png"]),
    ("minecraft:sheep", &["entity/sheep/sheep.png"]),
    ("minecraft:sheep#over", &["entity/sheep/sheep_wool.png", "entity/sheep/sheep_fur.png"]),
    ("minecraft:chicken", &["entity/chicken/chicken_temperate.png", "entity/chicken/temperate_chicken.png", "entity/chicken.png"]),
    ("minecraft:villager", &["entity/villager/villager.png"]),
    ("minecraft:wandering_trader", &["entity/wandering_trader/wandering_trader.png", "entity/wandering_trader.png"]),
    ("minecraft:creeper", &["entity/creeper/creeper.png"]),
    ("minecraft:spider", &["entity/spider/spider.png"]),
    ("minecraft:cave_spider", &["entity/spider/cave_spider.png"]),
    ("minecraft:enderman", &["entity/enderman/enderman.png"]),
    ("minecraft:horse", &["entity/horse/horse_brown.png"]),
    ("minecraft:skeleton_horse", &["entity/horse/horse_skeleton.png"]),
    ("minecraft:zombie_horse", &["entity/horse/horse_zombie.png"]),
    ("minecraft:donkey", &["entity/horse/donkey.png"]),
    ("minecraft:mule", &["entity/horse/mule.png"]),
    ("minecraft:wolf", &["entity/wolf/wolf.png"]),
    ("minecraft:cat", &["entity/cat/cat_tabby.png", "entity/cat/tabby.png"]),
    ("minecraft:ocelot", &["entity/cat/ocelot.png"]),
    ("minecraft:iron_golem", &["entity/iron_golem/iron_golem.png"]),
    ("minecraft:copper_golem", &["entity/copper_golem/copper_golem.png"]),
    ("minecraft:snow_golem", &["entity/snow_golem/snow_golem.png", "entity/snow_golem.png"]),
    ("minecraft:slime", &["entity/slime/slime.png"]),
    ("minecraft:slime#over", &["entity/slime/slime.png"]),
    ("minecraft:magma_cube", &["entity/slime/magmacube.png"]),
    ("minecraft:rabbit", &["entity/rabbit/rabbit_brown.png"]),
    ("minecraft:squid", &["entity/squid/squid.png"]),
    ("minecraft:glow_squid", &["entity/squid/glow_squid.png"]),
    ("minecraft:fox", &["entity/fox/fox.png"]),
    ("minecraft:goat", &["entity/goat/goat.png"]),
    ("minecraft:bee", &["entity/bee/bee.png"]),
    ("minecraft:polar_bear", &["entity/bear/polarbear.png"]),
    ("minecraft:piglin", &["entity/piglin/piglin.png"]),
    ("minecraft:piglin_brute", &["entity/piglin/piglin_brute.png"]),
    ("minecraft:zombified_piglin", &["entity/piglin/zombified_piglin.png"]),
    ("minecraft:witch", &["entity/witch/witch.png", "entity/witch.png"]),
    ("minecraft:pillager", &["entity/illager/pillager.png"]),
    ("minecraft:vindicator", &["entity/illager/vindicator.png"]),
    ("minecraft:evoker", &["entity/illager/evoker.png"]),
    ("minecraft:zombie_villager", &["entity/zombie_villager/zombie_villager.png"]),
    ("minecraft:llama", &["entity/llama/llama_creamy.png", "entity/llama/creamy.png"]),
    ("minecraft:trader_llama", &["entity/llama/llama_creamy.png", "entity/llama/creamy.png"]),
    ("minecraft:cod", &["entity/fish/cod.png"]),
    ("minecraft:salmon", &["entity/fish/salmon.png"]),
    ("minecraft:armor_stand", &["entity/armorstand/armorstand.png", "entity/armorstand/wood.png"]),
    ("minecraft:item_frame", &["block/item_frame.png"]),
    ("minecraft:glow_item_frame", &["block/glow_item_frame.png"]),
    ("minecraft:minecart", &["entity/minecart/minecart.png", "entity/minecart.png"]),
];

const CARTS: &[&str] =
    &["chest_minecart", "hopper_minecart", "furnace_minecart", "tnt_minecart", "spawner_minecart", "command_block_minecart"];

fn boat(name: &str) -> Option<String> {
    let (folder, wood) = match name {
        "boat" => ("boat", "oak"),
        "chest_boat" => ("chest_boat", "oak"),
        "bamboo_raft" | "bamboo_chest_raft" => return None,
        _ => match name.strip_suffix("_chest_boat") {
            Some(wood) => ("chest_boat", wood),
            None => ("boat", name.strip_suffix("_boat")?),
        },
    };
    wood.bytes().all(|one| one.is_ascii_lowercase() || one == b'_').then(|| format!("entity/{folder}/{wood}.png"))
}

pub fn textures_of(kind: &str) -> Vec<String> {
    let name = kind.strip_prefix("minecraft:").unwrap_or_default();
    let kind = if CARTS.contains(&name) { "minecraft:minecart" } else { kind };
    match MOBS.iter().find(|(one, _)| *one == kind) {
        Some((_, paths)) => paths.iter().map(|one| (*one).to_string()).collect(),
        None => boat(name).into_iter().collect(),
    }
}

pub fn wanted(kinds: &[String]) -> Vec<(String, Vec<String>)> {
    kinds
        .iter()
        .flat_map(|kind| [kind.clone(), format!("{kind}{OVER}")])
        .map(|key| {
            let paths = textures_of(&key);
            (key, paths)
        })
        .filter(|(_, paths)| !paths.is_empty())
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_a_picture_for_every_version() {
        assert_eq!(textures_of("minecraft:cow"), ["entity/cow/cow_temperate.png", "entity/cow/temperate_cow.png", "entity/cow/cow.png"]);
        assert_eq!(textures_of("minecraft:oak_boat"), ["entity/boat/oak.png"]);
        assert_eq!(textures_of("minecraft:pale_oak_chest_boat"), ["entity/chest_boat/pale_oak.png"]);
        assert_eq!(textures_of("minecraft:boat"), ["entity/boat/oak.png"]);
        assert_eq!(textures_of("minecraft:hopper_minecart"), textures_of("minecraft:minecart"));
        assert!(textures_of("somemod:cow").is_empty());
        assert!(textures_of("minecraft:../x_boat").is_empty());
        assert!(MOBS.iter().flat_map(|one| one.1).all(|path| crate::world::textures::safe_texture_path(path)));
    }

    #[test]
    fn asks_for_the_second_layer_too() {
        let keys: Vec<String> =
            wanted(&["minecraft:sheep".into(), "minecraft:cow".into(), "a:b".into()]).into_iter().map(|one| one.0).collect();
        assert_eq!(keys, ["minecraft:sheep", "minecraft:sheep#over", "minecraft:cow"]);
    }
}
