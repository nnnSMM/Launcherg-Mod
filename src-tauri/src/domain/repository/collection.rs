use crate::domain::{
    collection::{CollectionElement, NewCollectionElement, NewCollectionElementDetail},
    Id,
};
use anyhow::Result;
use async_trait::async_trait;
use chrono::{DateTime, Local, NaiveDate};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone)]
pub struct GameScreenshotCache {
    pub collection_element_id: i32,
    pub matched_title: Option<String>,
    pub screenshots_json: String,
    pub fetched_at: String,
    pub status: String,
}

#[derive(Debug, Clone)]
pub struct DailyPlayTime {
    pub collection_element_id: i32,
    pub play_date: String,
    pub play_time_seconds: i32,
}

#[derive(Debug, Clone)]
pub struct PlayTimeUpdate {
    pub operation_id: Option<String>,
    pub retain_operation_marker: bool,
    pub total_delta_seconds: i32,
    pub first_play_at_if_null: Option<DateTime<Local>>,
    pub last_play_at: Option<DateTime<Local>>,
    pub daily_increments: Vec<(NaiveDate, i32)>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeletionOperation {
    pub operation_id: String,
    pub entries_json: String,
    pub state: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplacementOperation {
    pub operation_id: String,
    pub current_id: i32,
    pub target_id: i32,
    pub previous_registration_json: Option<String>,
    pub backup_entries_json: String,
    pub state: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReplacementOperationStatus {
    Pending,
    Committed,
    RolledBack,
    NotFound,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReplacementPreviousState {
    pub registration: NewCollectionElement,
    pub thumbnail_width: Option<i32>,
    pub thumbnail_height: Option<i32>,
    pub updated_at: chrono::NaiveDateTime,
    pub detail_existed: bool,
}

#[async_trait]
pub trait CollectionRepository {
    async fn get_all_elements(&self) -> Result<Vec<CollectionElement>>;
    async fn get_registered_game_ids(&self) -> Result<Vec<Id<CollectionElement>>>;
    async fn get_element_by_element_id(
        &self,
        id: &Id<CollectionElement>,
    ) -> Result<Option<CollectionElement>>;
    async fn get_collection_element_registration(
        &self,
        id: &Id<CollectionElement>,
    ) -> Result<Option<NewCollectionElement>>;
    async fn get_replacement_previous_state(
        &self,
        id: &Id<CollectionElement>,
    ) -> Result<Option<ReplacementPreviousState>>;
    async fn upsert_collection_element(&self, new_elements: &NewCollectionElement) -> Result<()>;
    async fn restore_collection_element_registration(
        &self, previous: &NewCollectionElement, discord_approval: Option<&str>,
    ) -> Result<()>;
    async fn upsert_collection_element_thumbnail_size(
        &self,
        id: &Id<CollectionElement>,
        width: i32,
        height: i32,
    ) -> Result<()>;
    async fn get_null_thumbnail_size_element_ids(&self) -> Result<Vec<Id<CollectionElement>>>;
    #[allow(dead_code)]
    async fn remove_conflict_maps(&self) -> Result<()>;
    async fn delete_collection_element(
        &self,
        element_id: &Id<CollectionElement>,
        deletion_operation_id: Option<&str>,
    ) -> Result<()>;

    #[allow(dead_code)]
    async fn get_not_registered_detail_element_ids(&self) -> Result<Vec<Id<CollectionElement>>>;
    #[allow(dead_code)]
    async fn create_element_details(&self, details: Vec<NewCollectionElementDetail>) -> Result<()>;
    #[allow(dead_code)]
    async fn get_brandname_and_rubies(&self) -> Result<Vec<(String, String)>>;

    #[allow(dead_code)]
    async fn get_element_ids_by_is_nukige(
        &self,
        is_nukige: bool,
    ) -> Result<Vec<Id<CollectionElement>>>;
    #[allow(dead_code)]
    async fn get_element_ids_by_install_at_not_null(&self) -> Result<Vec<Id<CollectionElement>>>;
    #[allow(dead_code)]
    async fn get_element_ids_by_brandnames(
        &self,
        brandnames: &[String],
    ) -> Result<Vec<Id<CollectionElement>>>;
    #[allow(dead_code)]
    async fn get_element_ids_by_sellday(
        &self,
        since: &str,
        until: &str,
    ) -> Result<Vec<Id<CollectionElement>>>;

    async fn update_element_last_play_at_by_id(
        &self,
        id: &Id<CollectionElement>,
        last_play_at: DateTime<Local>,
    ) -> Result<()>;
    async fn update_element_like_at_by_id(
        &self,
        id: &Id<CollectionElement>,
        like_at: Option<DateTime<Local>>,
    ) -> Result<()>;
    async fn update_element_play_status_by_id(
        &self,
        id: &Id<CollectionElement>,
        play_status: i32,
    ) -> Result<()>;
    async fn update_play_status_batch(&self, ids: &[i32], play_status: i32) -> Result<()>;
    async fn apply_play_time_update(
        &self,
        id: &Id<CollectionElement>,
        update: PlayTimeUpdate,
    ) -> Result<i32>;
    async fn remove_applied_play_time_operation(&self, operation_id: &str) -> Result<()>;
    async fn get_daily_play_times(&self, id: &Id<CollectionElement>) -> Result<Vec<DailyPlayTime>>;
    async fn get_all_daily_play_times(&self) -> Result<Vec<DailyPlayTime>>;

    #[allow(dead_code)]
    async fn delete_element_by_id(&self, id: &Id<CollectionElement>) -> Result<()>;

    async fn touch(&self, id: &Id<CollectionElement>) -> Result<()>;

    async fn get_app_setting(&self, key: String) -> Result<Option<String>>;
    async fn set_app_setting(&self, key: String, value: Option<String>) -> Result<()>;

    async fn get_game_screenshot_cache(
        &self,
        collection_element_id: i32,
    ) -> Result<Option<GameScreenshotCache>>;
    async fn upsert_game_screenshot_cache(&self, cache: GameScreenshotCache) -> Result<()>;

    async fn update_collection_element_path(
        &self,
        id: &Id<CollectionElement>,
        exe_path: Option<String>,
        lnk_path: Option<String>,
    ) -> Result<()>;

    async fn create_deletion_operation(&self, operation_id: &str, entries_json: &str)
        -> Result<()>;
    async fn get_deletion_operations(&self) -> Result<Vec<DeletionOperation>>;
    async fn has_pending_deletion_operations(&self) -> Result<bool>;
    async fn quarantine_deletion_operation(
        &self,
        operation: &DeletionOperation,
        reason: &str,
    ) -> Result<bool>;
    async fn remove_deletion_operation(&self, operation_id: &str) -> Result<()>;
    async fn create_replacement_operation(&self, operation: &ReplacementOperation) -> Result<()>;
    async fn get_replacement_operation(
        &self,
        operation_id: &str,
    ) -> Result<Option<ReplacementOperation>>;
    async fn get_replacement_operations(&self) -> Result<Vec<ReplacementOperation>>;
    async fn has_pending_replacement_operations(&self) -> Result<bool>;
    async fn quarantine_replacement_operation(
        &self,
        operation: &ReplacementOperation,
        reason: &str,
    ) -> Result<bool>;
    async fn get_replacement_operation_status(
        &self,
        operation_id: &str,
    ) -> Result<ReplacementOperationStatus>;
    async fn rollback_replacement_operation(
        &self,
        operation_id: &str,
        target_id: &Id<CollectionElement>,
        previous: Option<&ReplacementPreviousState>,
    ) -> Result<bool>;
    async fn finalize_replacement_operation(
        &self,
        operation_id: &str,
        current_id: &Id<CollectionElement>,
        target_id: &Id<CollectionElement>,
        deletion_operation_id: Option<&str>,
    ) -> Result<bool>;
    async fn remove_replacement_operation(&self, operation_id: &str) -> Result<()>;
}
