#pragma once

#include <cstring>

namespace ColorPass {
constexpr char cmyk[] = "YMCK";
constexpr char markerPalette[] = "0123456789ABDEFGHIJLNOPQRSTUVWXZabcdefghijklmnopqrstuvwxyz";

inline int position(const char* order, char code) {
    const char* found = code ? std::strchr(order, code) : nullptr;
    return found ? static_cast<int>(found - order) : -1;
}

inline bool validFirst(char code) {
    return position(cmyk, code) >= 0 || code == markerPalette[0];
}

inline bool follows(char previous, char next) {
    const int oldCmyk = position(cmyk, previous);
    if (oldCmyk >= 0) return position(cmyk, next) > oldCmyk;
    const int oldMarker = position(markerPalette, previous);
    return oldMarker >= 0 && position(markerPalette, next) == oldMarker + 1;
}
}
