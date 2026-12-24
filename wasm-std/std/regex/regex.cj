package std.regex

import std.core.*

private const MAX_GROUPS: Int64 = 32

@FastNative
foreign func three_regex_create(pattern: CString, error: CString, errorCapacity: UIntNative): CPointer<Unit>

@FastNative
foreign func three_regex_destroy(handle: CPointer<Unit>): Unit

@FastNative
foreign func three_regex_find(handle: CPointer<Unit>, text: CString, offset: Int64,
                              starts: CPointer<Int64>, ends: CPointer<Int64>, maxGroups: Int32): Int32

@FastNative
foreign func three_regex_replace_all(handle: CPointer<Unit>, text: CString, replacement: CString,
                                     outputLength: CPointer<UIntNative>): CPointer<UInt8>

@FastNative
foreign func three_regex_free(pointer: CPointer<UInt8>): Unit

public class Match {
    private let text: String
    private let groups: Array<String>
    private let starts: Array<Int64>
    private let ends: Array<Int64>

    init(text: String, groups: Array<String>, starts: Array<Int64>, ends: Array<Int64>) {
        this.text = text
        this.groups = groups
        this.starts = starts
        this.ends = ends
    }

    public func matchString(group: Int64): String {
        if (group < 0 || group >= Int64(this.groups.size)) {
            return ""
        }
        return this.groups[group]
    }

    public func matchString(group: Int32): String {
        return this.matchString(Int64(group))
    }

    public func matchPosition(group: Int64): MatchPosition {
        if (group < 0 || group >= Int64(this.starts.size)) {
            return MatchPosition(-1, -1)
        }
        return MatchPosition(this.starts[group], this.ends[group])
    }

    public func matchPosition(group: Int32): MatchPosition {
        return this.matchPosition(Int64(group))
    }
}

public class MatchPosition {
    public let start: Int64
    public let end: Int64

    init(start: Int64, end: Int64) {
        this.start = start
        this.end = end
    }
}

public class Regex {
    private let handle: CPointer<Unit>

    public init(pattern: String) {
        let patternCs = unsafe { LibC.mallocCString(pattern) }
        let created = unsafe {
            three_regex_create(patternCs, CString(CPointer<UInt8>()), 0)
        }
        unsafe { LibC.free(patternCs) }
        if (created.isNull()) {
            throw Exception("Invalid regular expression: ${pattern}")
        }
        this.handle = created
    }

    ~init() {
        if (!this.handle.isNull()) {
            unsafe { three_regex_destroy(this.handle) }
        }
    }

    public func find(text: String, group!: Bool = false): Option<Match> {
        let textCs = unsafe { LibC.mallocCString(text) }
        let starts = Array<Int64>(MAX_GROUPS, repeat: -1)
        let ends = Array<Int64>(MAX_GROUPS, repeat: -1)
        let startsHandle = unsafe { acquireArrayRawData(starts) }
        let endsHandle = unsafe { acquireArrayRawData(ends) }
        let count = unsafe {
            three_regex_find(this.handle, textCs, 0, startsHandle.pointer, endsHandle.pointer, Int32(MAX_GROUPS))
        }
        unsafe {
            releaseArrayRawData(endsHandle)
            releaseArrayRawData(startsHandle)
            LibC.free(textCs)
        }
        if (count <= 0) {
            return None
        }
        let values = Array<String>(Int64(count), repeat: "")
        for (i in 0..Int64(count)) {
            let start = starts[i]
            let end = ends[i]
            values[i] = if (start >= 0 && end >= start) {
                text[start..end]
            } else {
                ""
            }
        }
        return Some(Match(text, values, starts, ends))
    }

    public func matches(text: String): Bool {
        return this.find(text).isSome()
    }

    public func replaceAll(text: String, replacement: String): String {
        let textCs = unsafe { LibC.mallocCString(text) }
        let replacementCs = unsafe { LibC.mallocCString(replacement) }
        let lengthBox = Array<UIntNative>(1, repeat: 0)
        let lengthHandle = unsafe { acquireArrayRawData(lengthBox) }
        let output = unsafe {
            three_regex_replace_all(this.handle, textCs, replacementCs, lengthHandle.pointer)
        }
        let length = lengthBox[0]
        unsafe {
            releaseArrayRawData(lengthHandle)
            LibC.free(replacementCs)
            LibC.free(textCs)
        }
        if (output.isNull()) {
            return text
        }
        let bytes = unsafe { Array<UInt8>(Int64(length), { i => (output + i).read() }) }
        unsafe { three_regex_free(output) }
        return String.fromUtf8(bytes)
    }
}
