#include <cstddef>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <regex>
#include <string>

namespace {

struct ThreeRegex {
    std::regex expression;
};

void write_error(char* error, std::size_t capacity, const char* message) {
    if (error == nullptr || capacity == 0) {
        return;
    }
    std::strncpy(error, message, capacity - 1);
    error[capacity - 1] = '\0';
}

}  // namespace

extern "C" {

void* three_regex_create(const char* pattern, char* error, std::size_t error_capacity) {
    if (pattern == nullptr) {
        write_error(error, error_capacity, "null regex pattern");
        return nullptr;
    }
    try {
        auto* result = new ThreeRegex{std::regex(pattern, std::regex::ECMAScript)};
        return result;
    } catch (const std::regex_error& ex) {
        write_error(error, error_capacity, ex.what());
        return nullptr;
    } catch (...) {
        write_error(error, error_capacity, "unknown regex error");
        return nullptr;
    }
}

void three_regex_destroy(void* handle) {
    delete static_cast<ThreeRegex*>(handle);
}

int three_regex_find(void* handle, const char* text, std::int64_t offset,
                     std::int64_t* starts, std::int64_t* ends, int max_groups) {
    if (handle == nullptr || text == nullptr || starts == nullptr || ends == nullptr) {
        return -1;
    }
    try {
        auto* regex = static_cast<ThreeRegex*>(handle);
        std::string input(text);
        if (offset < 0) {
            offset = 0;
        }
        if (offset > static_cast<std::int64_t>(input.size())) {
            return 0;
        }
        std::smatch match;
        auto begin = input.cbegin() + offset;
        if (!std::regex_search(begin, input.cend(), match, regex->expression)) {
            return 0;
        }
        int count = static_cast<int>(match.size());
        if (count > max_groups) {
            count = max_groups;
        }
        for (int i = 0; i < count; ++i) {
            if (match[i].matched) {
                starts[i] = offset + (match[i].first - input.cbegin());
                ends[i] = offset + (match[i].second - input.cbegin());
            } else {
                starts[i] = -1;
                ends[i] = -1;
            }
        }
        return count;
    } catch (...) {
        return -1;
    }
}

void* three_regex_replace_all(void* handle, const char* text, const char* replacement,
                              std::size_t* output_length) {
    if (handle == nullptr || text == nullptr || replacement == nullptr) {
        return nullptr;
    }
    try {
        auto* regex = static_cast<ThreeRegex*>(handle);
        std::string result = std::regex_replace(std::string(text), regex->expression, replacement);
        auto* output = static_cast<char*>(std::malloc(result.size() + 1));
        if (output == nullptr) {
            return nullptr;
        }
        std::memcpy(output, result.data(), result.size());
        output[result.size()] = '\0';
        if (output_length != nullptr) {
            *output_length = result.size();
        }
        return output;
    } catch (...) {
        return nullptr;
    }
}

void three_regex_free(void* pointer) {
    std::free(pointer);
}

}  // extern "C"
