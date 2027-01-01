#include "AEPlayerState.h"

#include "Net/UnrealNetwork.h"

AAEPlayerState::AAEPlayerState()
{
    bReplicates = true;
}

bool AAEPlayerState::ApplyCashDelta(int64 Delta)
{
    if (!HasAuthority())
    {
        return false;
    }

    if (Delta == 0)
    {
        return true;
    }

    if (Delta < 0)
    {
        if (Delta == TNumericLimits<int64>::Lowest() || Cash < -Delta)
        {
            return false;
        }
    }
    else if (Cash > TNumericLimits<int64>::Max() - Delta)
    {
        return false;
    }

    Cash += Delta;
    ForceNetUpdate();
    OnRep_Cash();
    return true;
}

void AAEPlayerState::OnRep_Cash()
{
    // UI widgets can bind to the replicated Cash property in the next UI stage.
}

void AAEPlayerState::GetLifetimeReplicatedProps(TArray<FLifetimeProperty>& OutLifetimeProps) const
{
    Super::GetLifetimeReplicatedProps(OutLifetimeProps);
    DOREPLIFETIME(AAEPlayerState, Cash);
}
