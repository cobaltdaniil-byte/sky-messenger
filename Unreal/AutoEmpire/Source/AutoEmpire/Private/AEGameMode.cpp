#include "AEGameMode.h"

#include "AEPlayerState.h"

AAEGameMode::AAEGameMode()
{
    // Keep player controllers during server travel between city areas.
    bUseSeamlessTravel = true;

    // Money and player-owned economy data must replicate from the host/server.
    PlayerStateClass = AAEPlayerState::StaticClass();
}
