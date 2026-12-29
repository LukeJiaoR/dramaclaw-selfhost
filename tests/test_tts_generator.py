import threading
from types import SimpleNamespace
from unittest.mock import AsyncMock, call

import pytest

from novelvideo.generators import tts_generator as tts


@pytest.mark.parametrize(
    "generator_type",
    [tts.EdgeTTSGenerator, tts.CosyVoiceTTSGenerator, tts.MockTTSGenerator],
)
async def test_batch_keeps_input_order_and_failed_items(
    generator_type, monkeypatch, tmp_path
):
    generator = generator_type()
    results = [tts.TTSResult(success=False), tts.TTSResult(success=True)]
    generate = AsyncMock(side_effect=results)
    monkeypatch.setattr(generator, "generate", generate)
    output = tmp_path / "speech"

    assert await generator.generate_batch(["甲", "乙"], str(output), "line") == results
    assert output.is_dir()
    assert generate.await_args_list == [
        call("甲", str(output / "line_001.mp3")),
        call("乙", str(output / "line_002.mp3")),
    ]


@pytest.mark.parametrize(
    "generator_type", [tts.EdgeTTSGenerator, tts.CosyVoiceTTSGenerator]
)
async def test_duration_uses_project_probe_off_event_loop(generator_type, monkeypatch):
    generator = generator_type()
    loop_thread = threading.get_ident()
    threads = []

    def probe(args, **kwargs):
        threads.append(threading.get_ident())
        return SimpleNamespace(stdout="2.25\n" if args[-1] == "voice.mp3" else "N/A")

    monkeypatch.setattr(tts, "run_project_subprocess", probe)

    assert await generator._get_audio_duration("voice.mp3") == 2.25
    assert await generator._get_audio_duration("empty.mp3") == 0.0
    assert len(threads) == 2
    assert loop_thread not in threads
