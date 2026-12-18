// Diskless Linux PID 1. Boot UUID and counter come from inside the guest.
#include <stdio.h>
#include <unistd.h>
#include <sys/mount.h>
#include <sys/stat.h>
int main(void) {
    char id[37]={0};
    mkdir("/proc",0755);
    if (mount("proc","/proc","proc",0,NULL)) return 1;
    FILE *f=fopen("/proc/sys/kernel/random/boot_id","r");
    if (!f || fscanf(f,"%36s",id)!=1) return 2;
    fclose(f);
    puts("GENESIS_INIT");
    for (unsigned long n=1;;n++) {
        printf("GENESIS_TICK %s %lu\n",id,n);
        fflush(stdout);
        usleep(150000);
    }
}
