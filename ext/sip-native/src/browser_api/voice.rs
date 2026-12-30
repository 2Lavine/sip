//! [INPUT]: 已授权的插件传入媒体链接、单声道采样或短句。
//! [OUTPUT]: 按固定清单转接微软在线语音，返回音频和格式。把可用的 NeuTTS 列在首位。首推 NeuTTS。配对扩展共用固定下载源和安装进度。 返回本机模型、任务回执、时间轴或 WAV。听写不入库。
//! [POS]: 网页转写复用媒体任务。短录音与离线朗读直连本机引擎。在线语音复用桌面朗读的缓存、限流与回退。
//! [PROTOCOL]: Update this header on change, then check AGENTS.md
use super::{Reply, SipState, StatusCode, json_reply};
use crate::{media, transcription};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use std::sync::{Arc, atomic::AtomicBool};
use subcast_core::{asr, db, local_tts, speech};

static AUDIO: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
static TTS_SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
static DOWNLOAD: parking_lot::Mutex<()> = parking_lot::Mutex::new(());

/// 与 src/utils/ttsCatalog.ts 的 edge 音色保持一致。音色名会写入 SSML，只接受清单内的值。
const EDGE_VOICES: [(&str, &str); 10] = [
    ("zh-CN-YunxiNeural", "云希 · 沉稳男声"),
    ("zh-CN-XiaoxiaoNeural", "晓晓 · 自然女声"),
    ("zh-CN-YunjianNeural", "云健 · 旁白男声"),
    ("zh-CN-XiaoyiNeural", "晓伊 · 温和女声"),
    ("zh-CN-YunyangNeural", "云扬 · 新闻男声"),
    ("zh-HK-HiuGaaiNeural", "晓佳 · 粤语女声"),
    ("zh-TW-HsiaoChenNeural", "晓臻 · 台湾女声"),
    ("en-US-AndrewMultilingualNeural", "Andrew · 多语男声"),
    ("en-US-AvaMultilingualNeural", "Ava · 多语女声"),
    ("en-US-AriaNeural", "Aria · 英文女声"),
];

/// 单语音色读不了假名、谚文或另一种文字时没有音频。中英长句由 speech 自动切换，这里补上其余情况。
fn edge_voice(requested: &str, text: &str) -> Result<&'static str> {
    let voice = if requested.is_empty() {
        EDGE_VOICES[0].0
    } else {
        EDGE_VOICES
            .iter()
            .find(|(id, _)| *id == requested)
            .context("请重新选择微软在线音色")?
            .0
    };
    if voice.contains("Multilingual") {
        return Ok(voice);
    }
    let has = |test: fn(char) -> bool| text.chars().any(test);
    Ok(if has(|c| matches!(c, 'ぁ'..='ヿ')) {
        "ja-JP-NanamiNeural"
    } else if has(|c| matches!(c, '가'..='힣')) {
        "ko-KR-SunHiNeural"
    } else if voice.starts_with("en-")
        && has(|c| matches!(c, '\u{3400}'..='\u{9fff}'))
        && !has(|c| c.is_ascii_alphabetic())
    {
        "zh-CN-XiaoxiaoNeural"
    } else {
        voice
    })
}

async fn edge_speak(state: &SipState, voice: &str, text: &str, rate: f64) -> Result<Value> {
    ensure!((1..=240).contains(&text.chars().count()), "请检查短句长度");
    let request = serde_json::from_value(json!({
        "engine":"edge", "protocol":"edge", "voice":edge_voice(voice, text)?, "text":text, "rate":rate
    }))?;
    let clip = speech::synthesize(&state.subcast.data, request)
        .await
        .context("微软在线语音暂时不可用，请检查网络后重试")?;
    let mime = if clip.path.ends_with(".wav") { "audio/wav" } else { "audio/mpeg" };
    let audio = tokio::fs::read(&clip.path).await.context("朗读音频已失效，请重试")?;
    Ok(json!({"ok":true,"audio":STANDARD.encode(audio),"mime":mime}))
}

pub(super) async fn dispatch(state: &Arc<SipState>, action: &str, bytes: &[u8]) -> Reply {
    let Ok(v) = serde_json::from_slice::<Value>(bytes) else {
        return json_reply(
            StatusCode::BAD_REQUEST,
            json!({"error":"语音请求格式不正确"}),
        );
    };
    match request(state, action, &v).await {
        Ok(result) => json_reply(StatusCode::OK, result),
        Err(e) => json_reply(
            StatusCode::BAD_REQUEST,
            json!({"ok":false,"error":e.to_string()}),
        ),
    }
}

fn catalog(state: &SipState) -> Value {
    let data = &state.subcast.data;
    let runtime = asr::find_crispasr(data).is_some();
    let models: Vec<_> = asr::list_models(data)
        .into_iter()
        .filter_map(|m| {
            let spec = asr::spec(&m.id)?;
            if spec.engine != "whisper" && !asr::crispasr_supported() {
                return None;
            }
            let installed = m.installed && (spec.engine == "whisper" || runtime);
            Some(json!({"id":m.id, "name":m.name, "size":m.size_mb, "installed":installed}))
        })
        .collect();
    let mut tts = local_tts::status(data);
    if subcast_core::neutts::supported() {
        tts.supported = true;
        tts.models.insert(0, local_tts::ModelState {
            id: "neutts".into(), installed: subcast_core::neutts::available(data), bytes: subcast_core::neutts::BYTES,
        });
    }
    let mut downloads: Vec<_> = state
        .list_tasks()
        .into_iter()
        .filter(|t| t.id.starts_with("model:") || t.id.starts_with("local-tts:"))
        .map(|t| json!({"id":t.id,"progress":t.progress,"done":t.done,"error":t.error}))
        .collect();
    let neu = subcast_core::neutts_download::status();
    let phase = neu["phase"].as_str().unwrap_or("idle");
    if phase != "idle" {
        downloads.push(json!({
            "id":"local-tts:neutts",
            "progress":neu["received"].as_f64().unwrap_or(0.) / subcast_core::neutts::BYTES as f64,
            "done":matches!(phase,"done"|"failed"|"cancelled"),
            "error":if phase == "failed" { Some("安装失败") } else { None }
        }));
    }
    let edge: Vec<_> = EDGE_VOICES.iter().map(|(id, name)| json!({"id":id,"name":name})).collect();
    json!({"ok":true,"asr":models,"tts":tts,"edge":edge,"downloads":downloads})
}

fn install(state: &Arc<SipState>, id: &str) -> Result<Value> {
    let _guard = DOWNLOAD.lock();
    if id == "neutts" {
        subcast_core::neutts_download::start(&state.subcast.data)?;
        return Ok(json!({"ok":true}));
    }
    let tts = local_tts::supported_model(id);
    ensure!(tts || asr::spec(id).is_some(), "请从模型列表选择");
    let list = catalog(state);
    let models = if tts {
        ensure!(local_tts::supported(), "当前系统不支持本机朗读");
        &list["tts"]["models"]
    } else {
        &list["asr"]
    };
    ensure!(
        models.as_array().is_some_and(|rows| rows
            .iter()
            .any(|m| m["id"] == id && m["installed"] == false)),
        "模型已安装或不可用"
    );
    ensure!(
        !state
            .list_tasks()
            .iter()
            .any(|t| !t.done && (t.id.starts_with("model:") || t.id.starts_with("local-tts:"))),
        "请等待当前模型安装完成"
    );
    if !tts {
        media::start_model_download(state.clone(), id.to_owned())?;
    } else {
        media::start_tts_download(state, id)?;
    }
    Ok(json!({"ok":true}))
}

fn installed(state: &SipState, id: &str) -> Result<asr::Resolved> {
    let data = &state.subcast.data;
    ensure!(
        asr::spec(id).is_some()
            && asr::list_models(data)
                .iter()
                .any(|m| m.id == id && m.installed),
        "请先在插件的「本机语音」中安装识别模型"
    );
    let spec = asr::resolve(data, id).context("识别模型不可用")?;
    ensure!(
        spec.engine == "whisper" || asr::find_crispasr(data).is_some(),
        "请先安装本机识别程序"
    );
    Ok(spec)
}

fn samples(encoded: &str) -> Result<Vec<f32>> {
    let bytes = STANDARD.decode(encoded).context("录音格式不正确")?;
    ensure!(
        (2..=120 * 32000).contains(&bytes.len()) && bytes.len() % 2 == 0,
        "每段录音最长 120 秒"
    );
    Ok(bytes
        .chunks_exact(2)
        .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.)
        .collect())
}

async fn recognize(state: &SipState, id: &str, encoded: &str) -> Result<Value> {
    let _slot = AUDIO.try_acquire().context("语音引擎正忙，请稍后重试")?;
    let model = installed(state, id)?;
    let audio = samples(encoded)?;
    let work = tempfile::tempdir()?;
    let cancel = Arc::new(AtomicBool::new(false));
    let segments = if model.engine == "whisper" {
        let path = work.path().join("voice.wav");
        asr::write_wav(&path, &audio)?;
        asr::run_worker(&path, &model.path, "auto", "", cancel, |_| {})
            .await
            .context("本机 Whisper 识别失败")?
            .segments
    } else {
        let bin = asr::find_crispasr(&state.subcast.data).context("请安装本机识别程序")?;
        asr::run_crispasr_stream_with_backend(
            &bin,
            &model.path,
            &audio,
            work.path(),
            "auto",
            &Default::default(),
            model.engine,
            cancel,
            |_| {},
            |_| {},
        )
        .await
        .context("本机识别失败，请检查模型")?
    };
    Ok(json!({"ok":true,"segments":segments}))
}

async fn request(state: &Arc<SipState>, action: &str, v: &Value) -> Result<Value> {
    let field = |key: &str| v[key].as_str().unwrap_or("").trim();
    let model = field("model");
    let ticket = field("ticket");
    match action {
        "models" => Ok(catalog(state)),
        "install" => install(state, model),
        "recognize" => recognize(state, model, field("pcm")).await,
        "speak" if model == "edge" => {
            let rate = v["rate"].as_f64().unwrap_or(1.).clamp(0.5, 2.);
            edge_speak(state, field("voice"), field("text"), rate).await
        }
        "speak" => {
            let _slot = TTS_SLOT.acquire().await.context("语音引擎不可用")?;
            let text = field("text");
            ensure!(
                (model == "neutts" || local_tts::supported_model(model)) && (1..=240).contains(&text.chars().count()),
                "请检查朗读模型或短句长度"
            );
            let rate = v["rate"].as_f64().unwrap_or(1.).clamp(0.5, 2.);
            let wav = if model == "neutts" {
                subcast_core::speech::neu_wav(&state.subcast.data, field("voice"), text).await
            } else {
                local_tts::synthesize(&state.subcast.data, model, field("voice"), text, rate).await
            }
                .context("本机朗读失败，请检查语音模型")?;
            Ok(json!({"ok":true,"wav":STANDARD.encode(wav)}))
        }
        "start" => {
            installed(state, model)?;
            ensure!(
                ticket.len() == 32 && ticket.bytes().all(|b| b.is_ascii_hexdigit()),
                "缺少转写编号"
            );
            let url = field("url");
            let target = url.to_string();
            tokio::task::spawn_blocking(move || {
                crate::generic_media::validate_safe_public_url(&target)
            })
            .await??;
            let item = media::subscribe_media(state, url).await?;
            let id = item["episode"]["id"]
                .as_str()
                .filter(|s| !s.is_empty())
                .context("请打开具体视频或单集")?;
            let id = db::get_episode_resolved(&state.subcast.db.lock(), id)?
                .context("未找到单集")?
                .id;
            if db::get_transcript(&state.subcast.db.lock(), &id)?.is_some() && v["replace"] != true
            {
                return Ok(json!({"ok":true,"existing":true}));
            }
            media::start_browser_job(state.clone(), id.clone(), model.into(), ticket.into())?;
            Ok(json!({"ok":true,"transcribing":true,"episodeId":id}))
        }
        "progress" | "stop" => {
            let id = field("episodeId");
            let task = transcription::browser_task(state, id, ticket, action == "stop")?;
            let mut reply = json!({"ok":true,"stage":task.stage,"progress":task.progress,"message":task.message,"done":task.done});
            if task.done && task.stage == "done" {
                let t = db::get_transcript(&state.subcast.db.lock(), id)?
                    .context("未找到生成的字幕")?;
                ensure!(!t.segments.is_empty(), "未识别到可用的语音");
                let rows: Vec<_> = t
                    .segments
                    .iter()
                    .map(|s| json!({"start":s.start,"end":s.end,"text":s.text}))
                    .collect();
                reply["segments"] = Value::Array(rows);
            }
            Ok(reply)
        }
        _ => bail!("请更新 Sip 和浏览器插件"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pcm_is_bounded_little_endian() {
        assert_eq!(
            samples(&STANDARD.encode([0, 128, 0, 64])).unwrap(),
            vec![-1., 0.5]
        );
        for malformed in ["", "xx", "AA=="] {
            assert!(samples(malformed).is_err());
        }
        assert!(samples(&STANDARD.encode(vec![0; 120 * 32000 + 2])).is_err());
    }

    #[test]
    fn edge_voices_are_listed_and_follow_text_language() {
        let pick = |voice, text| edge_voice(voice, text).unwrap();
        assert_eq!(pick("", "你好"), "zh-CN-YunxiNeural");
        assert_eq!(pick("zh-CN-XiaoxiaoNeural", "Hello"), "zh-CN-XiaoxiaoNeural");
        assert_eq!(pick("zh-CN-XiaoxiaoNeural", "これは"), "ja-JP-NanamiNeural");
        assert_eq!(pick("en-US-AriaNeural", "안녕"), "ko-KR-SunHiNeural");
        assert_eq!(pick("en-US-AriaNeural", "你好。"), "zh-CN-XiaoxiaoNeural");
        assert_eq!(pick("en-US-AvaMultilingualNeural", "これは"), "en-US-AvaMultilingualNeural");
        for bad in ["zh-CN-Unknown", "x'/><break/>"] {
            assert!(edge_voice(bad, "你好").is_err());
        }
        let desktop = include_str!("../../../../src/utils/ttsCatalog.ts");
        let list = desktop.split("  edge: {").nth(1).unwrap().split("  doubao: {").next().unwrap();
        let ids: Vec<_> = list
            .lines()
            .filter_map(|line| line.split("{ id: \"").nth(1)?.split('"').next())
            .collect();
        assert_eq!(ids, EDGE_VOICES.map(|(id, _)| id));
    }

    #[test]
    fn edge_speak_rejects_bad_input_before_going_online() {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(crate::test_state::make_test_state(dir.path()));
        let speak = |body: Value| state.rt.block_on(request(&state, "speak", &body));
        assert!(speak(json!({"model":"edge","text":""})).is_err());
        assert!(speak(json!({"model":"edge","text":"字".repeat(241)})).is_err());
        assert!(speak(json!({"model":"edge","voice":"other","text":"你好"})).is_err());
        let listed = state.rt.block_on(request(&state, "models", &json!({}))).unwrap();
        assert_eq!(listed["edge"].as_array().unwrap().len(), EDGE_VOICES.len());
    }

    #[test]
    fn old_browser_tab_cannot_cancel_next_run_or_read_old_subtitles() {
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(crate::test_state::make_test_state(dir.path()));
        let id = "voice-test-generation";
        let key = format!("transcribe:{id}");
        let ticket = "1234567890abcdef1234567890abcdef";
        let run = transcription::Job::start(id).unwrap();
        run.watch(ticket.into());
        state.update_task(&key, "transcribe", "starting", 0.1, "准备中", false, None);
        assert!(transcription::browser_task(&state, id, "wrong", true).is_err());
        assert!(!run.stopped());
        assert!(transcription::browser_task(&state, id, ticket, true).is_ok());
        assert!(run.stopped());
        state.update_task(&key, "transcribe", "stopped", 0., "已取消", true, None);
        run.finish_browser(&state);
        drop(run);
        state.tasks.lock().remove(&key);
        let query = json!({"episodeId":id,"ticket":ticket});
        let reply = state
            .rt
            .block_on(request(&state, "progress", &query))
            .unwrap();
        assert_eq!(reply["stage"], "stopped");
        assert!(reply.get("segments").is_none());
        let next = transcription::Job::start(id).unwrap();
        assert!(transcription::browser_task(&state, id, ticket, true).is_err());
        assert!(!next.stopped());
    }

    #[test]
    fn voice_requires_write_and_rejects_arbitrary_paths() {
        for action in [
            "models",
            "recognize",
            "speak",
            "install",
            "start",
            "stop",
            "progress",
        ] {
            assert!(super::super::super::requires_write(&format!(
                "/api/ext/voice/{action}"
            )));
        }
        let dir = tempfile::tempdir().unwrap();
        let state = Arc::new(crate::test_state::make_test_state(dir.path()));
        for action in ["recognize", "install", "speak", "start"] {
            assert!(
                state
                    .rt
                    .block_on(request(
                        &state,
                        action,
                        &json!({"model":"../other","text":"test"})
                    ))
                    .is_err()
            );
        }
    }
}
