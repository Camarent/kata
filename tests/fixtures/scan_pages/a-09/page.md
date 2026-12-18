Computer science
  Concurrency
    Deadlock
      (C) Deadlock
          - A deadlock is a situation where no member of a group of entities can proceed, because each waits for another member (possibly itself) to act
          - The awaited action is typically releasing a lock, or sending a message
          - Deadlocks are common in multiprocessing, parallel and distributed systems, because these use software or hardware locks to arbitrate shared resources and synchronize processes
          - In an operating system: a process waits for a resource held by another waiting process, which waits for a resource held by yet another waiting process
          - The system is deadlocked when a process stays indefinitely unable to change state because the resources it requested are held by a process that is itself waiting
          - In communications systems, deadlocks come mainly from lost or corrupted signals rather than from contention for resources
      Conditions
        (C) Coffman conditions
            - A deadlock on a resource can arise only if all four conditions hold at the same time: mutual exclusion, hold and wait, no preemption, circular wait
            - On systems with single-instance resources the four conditions are sufficient for deadlock
            - On systems with multiple instances of resources they only indicate that deadlock is possible
            - Most deadlock-handling approaches work by preventing one of the four, especially circular wait
        (C) Mutual exclusion (deadlock condition)
            - Resources are not shareable: only one process at a time may use each resource
            - Removing it means no process has exclusive access to a resource
            - That is impossible for resources that cannot be spooled, and even spooled resources can still deadlock
            - Algorithms that avoid mutual exclusion are called non-blocking synchronization algorithms
        (C) Hold and wait
            - A process holds at least one resource while requesting more resources held by other processes
            - Remedy 1: require each process to request all the resources it will need before it starts (or before a set of operations)
            - Drawback of remedy 1: the advance knowledge is often hard to get, and it uses resources inefficiently
            - Remedy 2: a process may request resources only when it holds none, so it must release everything and then request all it needs
            - Drawbacks of remedy 2: resources may sit allocated and unused for long periods, and a process needing a popular resource may wait forever (starvation)
            - These are called all-or-none algorithms (e.g. serializing tokens)
        (C) No preemption
            - A resource can be released only voluntarily by the process holding it
            - Removing it is difficult or impossible: a process must keep a resource for some time, or the result may be inconsistent or thrashing may occur
            - Not being able to preempt can interfere with a priority algorithm
            - Preempting a locked-out resource generally implies a rollback, which is very costly and to be avoided
            - Remedy: a process whose new request cannot be granted at once releases all the resources it holds
            - Lock-free and wait-free algorithms and optimistic concurrency control are algorithms that allow preemption
        (C) Circular wait
            - Each waiting process waits for a resource held by the next, and the last waits for one held by the first (P1 waits on P2 ... PN waits on P1)
            - Remedy: impose a partial order on resources through a hierarchy, and request resources in that order
            - If no obvious hierarchy exists, the resources' memory addresses have been used as the order, requesting in increasing order
            - Another remedy: disable interrupts during critical sections
      Handling deadlock
        (C) Deadlock handling approaches
            - The major approaches are: ignore deadlock, detect and recover, prevent, avoid
            - Most current operating systems cannot prevent deadlocks
            - Operating systems respond to deadlocks in different, non-standard ways
        (C) Ignoring deadlock (Ostrich algorithm)
            - It assumes deadlock will never occur
            - It is used when deadlocks are far apart in time and the data lost each time is tolerable
            - It is safe only if deadlocks are formally proven never to occur
        (C) Deadlock detection and recovery
            - Deadlocks are allowed to occur; the system state is examined to detect one, then it is corrected
            - The algorithm tracks resource allocation and process states, and rolls back and restarts one or more processes
            - Detecting an existing deadlock is easy, because the OS resource scheduler knows what each process holds and requests
            - Recovery option 1, process termination: abort all deadlocked processes, which is certain and fast but loses all their partial work
            - Or abort one process at a time, which costs more because after each abort the algorithm must check again for deadlock
            - The termination candidate is chosen by factors such as priority and age
            - Recovery option 2, resource preemption: take resources from processes and give them to others until the deadlock is broken
        (C) Deadlock prevention   [the remedy for each condition is a point of that condition's concept]
            - It works by making one of the four Coffman conditions impossible
        (C) Deadlock avoidance
            - Like prevention, it ensures deadlock does not occur, but it is a different approach despite the similar name
            - It imposes no conditions; instead each resource request is analyzed and granted only if it is safe
            - "Safe" means no possibility of future deadlock if the resource is allocated
            - It requires advance information from each process about which resources it will request and use during its lifetime
            - That requirement is its main drawback
            - Banker's algorithm is one of the most used avoidance algorithms
      Related failures
        (C) Livelock
            - In a livelock, as in deadlock, none of the processes progresses, but their states keep changing with respect to each other
            - Livelock is a special case of resource starvation
            - Some deadlock detect-and-recover algorithms risk livelock: if more than one process acts, detection is triggered again and again
            - The fix: only one process takes action, chosen arbitrarily or by priority
        (C) Resource starvation
            - In general, starvation only means that a specific process is not progressing
            - One cause: a process needing a popular resource that is always allocated to some other process
        (C) Distributed deadlock
            - It can occur in distributed systems that use distributed transactions or concurrency control
            - It is harder to detect and resolve than in centralized systems, because there is no shared memory and nodes must coordinate
            - Techniques: wait-for graphs, distributed algorithms such as edge chasing (e.g. Chandy-Misra-Haas), and prevention such as timeouts
            - The challenge is consistency, and avoiding false positives and negatives caused by network delays or partial failures
        (C) Phantom deadlock
            - It is a deadlock that a distributed system falsely detects because of internal delays, but which does not exist
            - Example rule: if a process releases R1 and then requests R2, and the release message is delayed or lost, the coordinator may see "holds R1, requests R2" and wrongly report deadlock
