#!/usr/bin/env python3
"""从 Objective-C 的 Foundation JSON 字面量提取实际 DeviceProfile，并对照官方 OpenAPI。
这是契约/源码回归，不会冒充原生运行或真实服务器测试。
"""
import json, pathlib, re, sys, unittest
ROOT = pathlib.Path(__file__).resolve().parents[1]
SOURCE = (ROOT / 'Luma/Jellyfin.m').read_text()
WEB = (ROOT / 'Luma/Web/playback.js').read_text()
MAIN = (ROOT / 'Luma/main.m').read_text()

class LiteralParser:
    def __init__(self, text): self.text, self.pos = text, 0
    def ws(self):
        while self.pos < len(self.text) and self.text[self.pos].isspace(): self.pos += 1
    def val(self):
        self.ws(); s = self.text; i = self.pos
        if s.startswith('@{', i):
            self.pos += 2; out = {}; self.ws()
            while not s.startswith('}', self.pos):
                key = self.val(); self.ws(); assert s[self.pos] == ':'; self.pos += 1
                out[key] = self.val(); self.ws()
                if s[self.pos] == ',': self.pos += 1
                else: break
            self.ws(); assert s[self.pos] == '}'; self.pos += 1; return out
        if s.startswith('@[', i):
            self.pos += 2; out = []; self.ws()
            while not s.startswith(']', self.pos):
                out.append(self.val()); self.ws()
                if s[self.pos] == ',': self.pos += 1
                else: break
            self.ws(); assert s[self.pos] == ']'; self.pos += 1; return out
        if s.startswith('@"', i):
            value, end = json.JSONDecoder().raw_decode(s[i + 1:]); self.pos = i + 1 + end; return value
        for token, value in [('@YES', True), ('@NO', False)]:
            if s.startswith(token, i): self.pos += len(token); return value
        match = re.match(r'@(-?\d+(?:\.\d+)?)', s[i:])
        assert match, s[i:i + 80]
        self.pos += len(match[0]); return json.loads(match[1])

def actual_profile():
    start = SOURCE.index('return @{', SOURCE.index('- (NSDictionary *)deviceProfile')) + len('return ')
    return LiteralParser(SOURCE[start:]).val()

class ContractTests(unittest.TestCase):
    def test_profile_does_not_advertise_mkv_or_unimplemented_codecs(self):
        p = actual_profile(); direct = p['DirectPlayProfiles'][0]
        self.assertEqual(direct['Container'], 'mp4,m4v'); self.assertEqual(direct['VideoCodec'], 'h264')
        self.assertEqual(direct['AudioCodec'], 'aac'); self.assertEqual(p['SubtitleProfiles'], [])
    def test_hls_transcoding_profile_and_limits(self):
        p = actual_profile(); hls = p['TranscodingProfiles'][0]
        self.assertEqual(hls['Container'], 'ts'); self.assertEqual(hls['Protocol'], 'hls')
        self.assertEqual(hls['MaxAudioChannels'], '2'); self.assertIs(type(hls['MinSegments']), int)
        self.assertTrue(hls['BreakOnNonKeyFrames']); self.assertEqual(p['MaxStreamingBitrate'], 20000000)
    def test_authorization_and_url_key_use_current_contract(self):
        self.assertIn('MediaBrowser Client=', SOURCE); self.assertIn('forHTTPHeaderField:@"Authorization"', SOURCE)
        self.assertIn('queryItemWithName:@"ApiKey" value:token', SOURCE)
        self.assertNotIn('source[@"DirectStreamUrl"]', SOURCE); self.assertNotIn('source[@"Path"]', SOURCE)
    def test_playback_reply_contains_only_public_handle(self):
        reply = re.search(r'completion\(@\{@"ok": @YES, @"playbackId": handle.*?\}\);', SOURCE, re.S)[0]
        self.assertNotIn('@"url"', reply); self.assertNotIn('@"headers"', reply); self.assertNotIn('@"token"', reply)
        self.assertIn('source.playbackId}', WEB); self.assertIn('activatePlaybackHandle:msg[@"playbackId"]', MAIN)
    def test_playback_lifecycle_and_precise_cleanup_exist(self):
        for path in ['Sessions/Playing', 'Sessions/Playing/Progress', 'Sessions/Playing/Stopped', 'Videos/ActiveEncodings']:
            self.assertIn('@"' + path + '"', SOURCE)
        self.assertIn('@"PositionTicks": @(ticks)', SOURCE); self.assertIn('@"Failed"', SOURCE)
        self.assertIn('queryItemWithName:@"playSessionId"', SOURCE)
        self.assertIn('self->_eventRunning = NO;', SOURCE)
    def test_all_profile_properties_match_two_official_openapi_versions(self):
        base = ROOT / 'tests/fixtures'
        for version in ['10.10.7', '10.11.0']:
            spec = json.loads((base / f'jellyfin-{version}-contract.json').read_text())
            self.assertEqual(spec['info']['version'], version)
            def validate(value, schema):
                if '$ref' in schema:
                    name = schema['$ref'].split('/')[-1]; schema = spec['components']['schemas'][name]
                if 'enum' in schema: self.assertIn(value, schema['enum'])
                if isinstance(value, dict):
                    props = schema.get('properties', {})
                    for key, child in value.items():
                        self.assertIn(key, props, f'{version}: unsupported {key}')
                        validate(child, props[key])
                elif isinstance(value, list):
                    for child in value: validate(child, schema['items'])
                elif schema.get('type') == 'integer': self.assertIs(type(value), int)
                elif schema.get('type') == 'string': self.assertIsInstance(value, str)
                elif schema.get('type') == 'boolean': self.assertIs(type(value), bool)
            validate(actual_profile(), spec['components']['schemas']['DeviceProfile'])

if __name__ == '__main__': unittest.main(verbosity=2)
