#include "input_lease.h"

#include <limits.h>
#include <node_api.h>
#include <string.h>
#include <unistd.h>

static napi_value acquire(napi_env env, napi_callback_info args) {
    size_t count = 1, length;
    napi_value argv[1], value;
    char state[PATH_MAX];
    if (napi_get_cb_info(env, args, &count, argv, NULL, NULL) != napi_ok || count != 1
        || napi_get_value_string_utf8(env, argv[0], NULL, 0, &length) != napi_ok
        || length == 0 || length >= sizeof(state)
        || napi_get_value_string_utf8(env, argv[0], state, sizeof(state), &length) != napi_ok
        || strlen(state) != length) {
        napi_throw_type_error(env, NULL, "expected state directory");
        return NULL;
    }
    int fd;
    int status = input_lease_acquire_shared(state, &fd);
    if (napi_create_int32(env, status == 0 ? fd : -status, &value) != napi_ok) {
        if (status == 0) close(fd);
        return NULL;
    }
    return value;
}

NAPI_MODULE_INIT() {
    napi_property_descriptor properties[] = {
        {.utf8name = "acquire", .method = acquire, .attributes = napi_default}
    };
    if (napi_define_properties(env, exports, 1, properties) != napi_ok) return NULL;
    return exports;
}
