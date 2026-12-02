pub mod all_game_cache;
pub mod collection;
pub(crate) mod discord_presence;
pub mod error;
pub mod explored_cache;
pub mod file;
mod file_test;
pub mod game_tracker;
pub mod models;

pub mod pause_manager;
pub mod process;
// Windows screenshot folder events cannot identify the source game.
#[allow(dead_code)]
pub mod screenshot_watcher;
