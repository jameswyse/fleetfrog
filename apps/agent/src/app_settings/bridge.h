#import <AppKit/AppKit.h>

char *_Nonnull fleetfrog_settings(const char *_Nullable choice);
void fleetfrog_free_settings(char *_Nonnull settings);
void fleetfrog_settings_closed(void);
NSImage *_Nonnull fleetfrog_frog(bool colour) NS_RETURNS_RETAINED;
NSImage *_Nullable fleetfrog_tool_mark(const char *_Nonnull tool) NS_RETURNS_RETAINED;
char *_Nonnull fleetfrog_setup(const char *_Nullable input);
