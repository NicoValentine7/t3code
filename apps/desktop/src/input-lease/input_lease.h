#ifndef INPUT_LEASE_H
#define INPUT_LEASE_H

enum {
    INPUT_LEASE_ERROR = 1,
    INPUT_LEASE_BUSY = 3,
    INPUT_LEASE_RECOVERY_REQUIRED = 4
};

/* The caller owns the resulting close-on-exec descriptor on success. */
int input_lease_acquire_shared(const char *state, int *descriptor);

#endif
