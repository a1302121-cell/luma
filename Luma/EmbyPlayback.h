// Shared AVPlayer capability predicates. Keep these honest: MKV is not an AVPlayer container.
#ifndef LUMA_EMBY_PLAYBACK_H
#define LUMA_EMBY_PLAYBACK_H
#include <stdbool.h>
#include <string.h>
#include <strings.h>
static inline bool LumaEmbyMP4Container(const char *value) {
    return value && (!strcasecmp(value,"mp4") || !strcasecmp(value,"m4v") || !strcasecmp(value,"mov"));
}
static inline bool LumaEmbyVideoCodec(const char *value, int depth, bool hdr) {
    if (!value || hdr) return false;
    if (!strcasecmp(value,"h264")) return depth <= 8;
    if (!strcasecmp(value,"hevc") || !strcasecmp(value,"h265")) return depth <= 10;
    return false;
}
static inline bool LumaEmbyAudioCodec(const char *value) {
    return value && (!strcasecmp(value,"aac") || !strcasecmp(value,"mp3") ||
        !strcasecmp(value,"ac3") || !strcasecmp(value,"eac3") || !strcasecmp(value,"alac"));
}
// A server's SupportsDirectPlay flag is necessary but NOT sufficient.
static inline bool LumaEmbyAllowStatic(bool force, bool serverAllows, bool nativeSource) {
    return !force && serverAllows && nativeSource;
}
#endif
