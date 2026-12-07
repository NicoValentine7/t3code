#include "input_lease.h"

#include <errno.h>
#include <fcntl.h>
#include <sys/file.h>
#include <sys/stat.h>
#include <unistd.h>

int input_lease_acquire_shared(const char *state, int *descriptor) {
    int result = INPUT_LEASE_ERROR;
    int dir = open(state, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC);
    if (dir < 0) return result;

    struct stat info;
    if (fstat(dir, &info) < 0 || info.st_uid != geteuid() || (info.st_mode & 07777) != 0700) {
        close(dir);
        return result;
    }
    int fd = openat(dir, "input.guard", O_RDWR | O_CREAT | O_NOFOLLOW | O_CLOEXEC | O_NONBLOCK, 0600);
    if (fd < 0) {
        close(dir);
        return result;
    }
    if (fstat(fd, &info) < 0 || !S_ISREG(info.st_mode) || info.st_uid != geteuid()
        || (info.st_mode & 07777) != 0600 || info.st_nlink != 1) goto done;

    if (flock(fd, LOCK_SH | LOCK_NB) < 0) {
        if (errno == EWOULDBLOCK || errno == EAGAIN) result = INPUT_LEASE_BUSY;
        goto done;
    }
    if (fstatat(dir, "pending.json", &info, AT_SYMLINK_NOFOLLOW) == 0) {
        result = INPUT_LEASE_RECOVERY_REQUIRED;
        goto done;
    }
    if (errno != ENOENT) goto done;

    *descriptor = fd;
    result = 0;

done:
    if (result != 0) close(fd);
    close(dir);
    return result;
}
