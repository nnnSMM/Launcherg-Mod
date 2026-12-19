use derive_new::new;
use serde::{Deserialize, Serialize};

use crate::domain::{self, file::CollectionImageDirs};

#[allow(clippy::too_many_arguments)]
#[derive(new, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CollectionElement {
    pub id: i32,
    pub gamename: String,
    pub gamename_ruby: String,
    pub brandname: String,
    pub brandname_ruby: String,
    pub sellday: String,
    pub is_nukige: bool,
    pub exe_path: Option<String>,
    pub lnk_path: Option<String>,
    pub thumbnail: String,
    pub icon: String,
    pub install_at: Option<String>,
    pub first_play_at: Option<String>,
    pub last_play_at: Option<String>,
    pub like_at: Option<String>,
    pub play_status: i32,
    pub total_play_time_seconds: i32,
    pub registered_at: String,
    pub updated_at: String,
    pub thumbnail_width: Option<i32>,
    pub thumbnail_height: Option<i32>,
}

impl CollectionElement {
    pub fn from_domain(
        dirs: &CollectionImageDirs,
        st: domain::collection::CollectionElement,
    ) -> Self {
        CollectionElement::new(
            st.id.value,
            st.gamename,
            st.gamename_ruby,
            st.brandname,
            st.brandname_ruby,
            st.sellday,
            st.is_nukige,
            st.exe_path,
            st.lnk_path,
            dirs.thumbnail(&st.id),
            dirs.icon(&st.id),
            st.install_at.map(|v| v.to_rfc3339()),
            st.first_play_at.map(|v| v.to_rfc3339()),
            st.last_play_at.map(|v| v.to_rfc3339()),
            st.like_at.map(|v| v.to_rfc3339()),
            st.play_status,
            st.total_play_time_seconds,
            st.created_at.to_rfc3339(),
            st.updated_at.to_rfc3339(),
            st.thumbnail_width,
            st.thumbnail_height,
        )
    }
}

#[derive(Serialize, Deserialize)]
pub struct CalculateDistanceKV {
    pub key: String,
    pub value: String,
}

// the payload type must implement `Serialize` and `Clone`.
#[derive(new, Clone, serde::Serialize)]
pub struct ProgressPayload {
    pub message: String,
}

#[derive(new, Clone, serde::Serialize)]
pub struct ProgressLivePayload {
    pub max: Option<i32>,
}
